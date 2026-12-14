// Prépare un fichier de désaveu Google à partir d'un export CSV de Semrush.
//
//   node scripts/disavow.mjs <export-semrush.csv> [dossier-de-sortie=.]
//
// Accepte l'export « Backlinks » (une ligne par lien : Source url, Anchor,
// Page ascore…) comme l'export « Referring domains » (une ligne par domaine :
// Domain, Domain ascore…). Les colonnes sont repérées par leur nom, et le
// séparateur (virgule ou point-virgule) est détecté.
//
// Produit deux fichiers, sans rien envoyer nulle part :
//   · disavow.txt         — lignes « domain:exemple.xyz », au format attendu par
//                           l'outil de désaveu de Google Search Console ;
//   · disavow-recap.txt   — chaque domaine, sa décision et la raison.
//
// RÈGLES, dans cet ordre :
//   1. CONSERVÉ si Authority Score > 10, ou si le domaine est un annuaire
//      français connu (liste ANNUAIRES ci-dessous) : un lien d'annuaire réel
//      ne se désavoue jamais, c'est la citation qui ancre la fiche locale.
//   2. DÉSAVOUÉ si l'extension est .xyz, .shop, .top ou .online.
//   3. DÉSAVOUÉ si une ancre relève de la vente de liens ou du spam anglophone.
//   4. À EXAMINER sinon. Un domaine « sans rapport » ne se reconnaît pas à
//      coup sûr par programme : il est listé dans le récapitulatif pour un tri
//      à la main, et n'entre PAS dans disavow.txt.
//
// PRUDENCE. Google ignore déjà l'essentiel des liens de spam et recommande de
// ne désavouer qu'en cas de liens artificiels créés pour le site, ou d'action
// manuelle signalée dans Search Console. Désavouer un bon lien fait perdre son
// effet. Relire disavow-recap.txt avant tout envoi ; l'envoi se fait à la main,
// par le propriétaire de la propriété Search Console.
import fs from 'node:fs';
import path from 'node:path';

const [fichier, sortie = '.'] = process.argv.slice(2);
if (!fichier) {
  console.error('Usage : node scripts/disavow.mjs <export-semrush.csv> [dossier-de-sortie]');
  process.exit(2);
}

const SEUIL_AS = 10;
const EXTENSIONS = ['xyz', 'shop', 'top', 'online'];
// Annuaires et plateformes de citation locale français. Comparés au domaine
// enregistré (sous-domaines compris).
const ANNUAIRES = [
  'pagesjaunes.fr', 'solocal.com', 'mappy.com', '118712.fr', '118000.fr', 'cylex-france.fr',
  'cylex.fr', 'hoodspot.fr', 'justacote.com', 'kompass.com', 'societe.com', 'pappers.fr',
  'infogreffe.fr', 'verif.com', 'annuaire-entreprises.data.gouv.fr', 'data.gouv.fr',
  'manageo.fr', 'europages.fr', 'yelp.fr', 'yelp.com', 'starofservice.com', 'habitatpresto.com',
  'travaux.com', 'houzz.fr', 'lesbonsartisans.fr', 'artisans-du-batiment.com', 'meilleur-artisan.fr',
  'fr.bing.com', 'bing.com', 'google.com', 'facebook.com', 'linkedin.com', 'instagram.com',
  'trustpilot.com', 'tripadvisor.fr', 'waze.com', 'apple.com', 'pagesblanches.fr', 'leboncoin.fr',
];
// Ancres de vente de liens ou de spam, en anglais pour l'essentiel.
const ANCRE_SPAM =
  /\b(buy|cheap|backlinks?|link ?building|guest ?post|seo (service|package|agency)|casino|slots?|betting|bet\b|poker|viagra|cialis|pharmacy|loans?|payday|crypto|bitcoin|forex|porn|xxx|escort|dating|replica|essay|followers|traffic bot|domain authority|\bda ?\d{2}\b|\bdr ?\d{2}\b)/i;

// --- Lecture du CSV --------------------------------------------------------
const brut = fs.readFileSync(fichier, 'utf8').replace(/^﻿/, '');
const premiere = brut.split(/\r?\n/, 1)[0];
const sep = (premiere.match(/;/g) || []).length > (premiere.match(/,/g) || []).length ? ';' : ',';

function lignesCsv(texte) {
  const lignes = [];
  let champ = '', ligne = [], guillemets = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (guillemets) {
      if (c === '"' && texte[i + 1] === '"') { champ += '"'; i++; }
      else if (c === '"') guillemets = false;
      else champ += c;
    } else if (c === '"') guillemets = true;
    else if (c === sep) { ligne.push(champ); champ = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texte[i + 1] === '\n') i++;
      ligne.push(champ); champ = '';
      if (ligne.some((v) => v !== '')) lignes.push(ligne);
      ligne = [];
    } else champ += c;
  }
  ligne.push(champ);
  if (ligne.some((v) => v !== '')) lignes.push(ligne);
  return lignes;
}

const [entete, ...donnees] = lignesCsv(brut);
const col = (...noms) => entete.findIndex((h) => noms.includes(h.trim().toLowerCase()));
const iDomaine = col('domain', 'referring domain', 'source domain');
const iSource = col('source url', 'source_url', 'referring page url');
const iAncre = col('anchor', 'anchor text');
const iAs = col('domain ascore', 'domain authority score', 'authority score', 'ascore', 'page ascore');
if (iDomaine < 0 && iSource < 0) {
  console.error('Colonne « Domain » ou « Source url » introuvable. En-tête lu :', entete.join(' | '));
  process.exit(2);
}

const domaineDe = (ligne) => {
  let d = iDomaine >= 0 ? ligne[iDomaine] : '';
  if (!d && iSource >= 0) {
    try { d = new URL(ligne[iSource]).hostname; } catch { d = ''; }
  }
  return d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
};

// --- Agrégation par domaine ------------------------------------------------
const domaines = new Map();
for (const ligne of donnees) {
  const d = domaineDe(ligne);
  if (!d) continue;
  const e = domaines.get(d) || { as: 0, ancres: new Set(), liens: 0 };
  e.liens++;
  const as = iAs >= 0 ? Number(String(ligne[iAs]).replace(',', '.')) : NaN;
  if (Number.isFinite(as)) e.as = Math.max(e.as, as);
  if (iAncre >= 0 && ligne[iAncre]) e.ancres.add(ligne[iAncre].trim());
  domaines.set(d, e);
}

const estAnnuaire = (d) => ANNUAIRES.some((a) => d === a || d.endsWith('.' + a));
const extension = (d) => d.split('.').pop();

const decisions = [];
for (const [d, e] of domaines) {
  let decision, raison;
  const ancreSpam = [...e.ancres].find((a) => ANCRE_SPAM.test(a));
  if (e.as > SEUIL_AS) [decision, raison] = ['conservé', `Authority Score ${e.as}`];
  else if (estAnnuaire(d)) [decision, raison] = ['conservé', 'annuaire français connu'];
  else if (EXTENSIONS.includes(extension(d))) [decision, raison] = ['désavoué', `extension .${extension(d)}`];
  else if (ancreSpam) [decision, raison] = ['désavoué', `ancre « ${ancreSpam.slice(0, 60)} »`];
  else [decision, raison] = ['à examiner', `AS ${e.as}, ${e.liens} lien(s)`];
  decisions.push({ d, decision, raison, liens: e.liens });
}
decisions.sort((a, b) => a.decision.localeCompare(b.decision) || a.d.localeCompare(b.d));

// --- Sortie ----------------------------------------------------------------
fs.mkdirSync(sortie, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
const desavoues = decisions.filter((x) => x.decision === 'désavoué');
fs.writeFileSync(
  path.join(sortie, 'disavow.txt'),
  [`# Désaveu serrurier-meaux.fr — généré le ${date} depuis ${path.basename(fichier)}`, `# ${desavoues.length} domaines. Relu avant envoi : oui / non`, ...desavoues.map((x) => `domain:${x.d}`)].join('\n') + '\n',
);

const compte = (k) => decisions.filter((x) => x.decision === k).length;
const recap = [
  `Désaveu serrurier-meaux.fr — ${date}`,
  `Source : ${path.basename(fichier)} — ${donnees.length} lignes, ${decisions.length} domaines`,
  `Conservés : ${compte('conservé')}   Désavoués : ${compte('désavoué')}   À examiner : ${compte('à examiner')}`,
  '',
  ...decisions.map((x) => `${x.decision.padEnd(11)} ${x.d.padEnd(45)} ${x.raison}`),
];
fs.writeFileSync(path.join(sortie, 'disavow-recap.txt'), recap.join('\n') + '\n');
console.log(recap.slice(0, 3).join('\n'));
console.log(`\nÉcrit : ${path.join(sortie, 'disavow.txt')} et ${path.join(sortie, 'disavow-recap.txt')}`);
