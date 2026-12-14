// Mesure la ressemblance entre les pages de zone du site construit (dist/).
//
// Chaque page est réduite au texte de son <main>, découpé en suites de cinq
// mots (5-grammes). Pour chaque paire de pages, on calcule la part de 5-grammes
// communs (indice de Jaccard). Une paire au-dessus du seuil est signalée.
//
// Complément de .github/scripts/ressemblance-zones.mjs, qui mesure le site en
// ligne : celui-ci travaille hors connexion, sur le build local, pour juger
// d'une modification AVANT de la publier.
//
//   npm run build && node scripts/check-duplicate.mjs [seuil=40] [dossier=dist/zones]
//
// Code de sortie 1 si au moins une paire dépasse le seuil : utilisable en
// contrôle, mais il ne bloque rien tant qu'on ne l'appelle pas dans un workflow.
import fs from 'node:fs';
import path from 'node:path';

const seuil = Number(process.argv[2] ?? 40);
const dossier = process.argv[3] ?? 'dist/zones';

const texte = (html) => {
  const main = (html.match(/<main[^>]*>([\s\S]*?)<\/main>/) || [, html])[1];
  return main
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .toLowerCase()
    .replace(/[^a-zà-ÿœ0-9]+/g, ' ')
    .trim()
    .split(' ');
};
const tuiles = (mots, n = 5) => {
  const s = new Set();
  for (let i = 0; i + n <= mots.length; i++) s.add(mots.slice(i, i + n).join(' '));
  return s;
};

if (!fs.existsSync(dossier)) {
  console.error(`${dossier} introuvable : lancer « npm run build » d'abord.`);
  process.exit(2);
}

const pages = fs
  .readdirSync(dossier, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(dossier, e.name, 'index.html')))
  .map((e) => {
    const mots = texte(fs.readFileSync(path.join(dossier, e.name, 'index.html'), 'utf8'));
    return { slug: e.name, mots: mots.length, t: tuiles(mots) };
  });

const freq = new Map();
for (const p of pages) for (const x of p.t) freq.set(x, (freq.get(x) || 0) + 1);

const paires = [];
for (let i = 0; i < pages.length; i++) {
  for (let j = i + 1; j < pages.length; j++) {
    const a = pages[i], b = pages[j];
    let inter = 0;
    for (const x of a.t) if (b.t.has(x)) inter++;
    paires.push({ a: a.slug, b: b.slug, pct: (100 * inter) / (a.t.size + b.t.size - inter) });
  }
}
paires.sort((x, y) => y.pct - x.pct);

const moyenne = paires.reduce((s, p) => s + p.pct, 0) / (paires.length || 1);
console.log(`${pages.length} pages, ${paires.length} paires — ressemblance moyenne ${moyenne.toFixed(1)} %, max ${paires[0]?.pct.toFixed(1)} %`);
console.log('\nTexte propre à chaque page (5-grammes absents de toutes les autres) :');
for (const p of [...pages].sort((x, y) => x.slug.localeCompare(y.slug))) {
  let propres = 0;
  for (const x of p.t) if (freq.get(x) === 1) propres++;
  console.log(`  ${p.slug.padEnd(36)} ${String(p.mots).padStart(5)} mots  ${((100 * propres) / p.t.size).toFixed(0).padStart(3)} % propre`);
}
const auDessus = paires.filter((p) => p.pct > seuil);
console.log(`\nPaires au-dessus de ${seuil} % : ${auDessus.length} / ${paires.length}`);
for (const p of auDessus.slice(0, 15)) console.log(`  ${p.pct.toFixed(1).padStart(5)} %  ${p.a} ↔ ${p.b}`);
if (auDessus.length > 15) console.log(`  … et ${auDessus.length - 15} autres`);
process.exit(auDessus.length ? 1 : 0);
