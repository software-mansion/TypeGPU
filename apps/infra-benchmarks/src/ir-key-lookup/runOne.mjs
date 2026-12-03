// Usage: node runOne.mjs <str|sym|symconst> <benchResolve|benchTrace|benchMono|benchCold>
const [, , variant, bench] = process.argv;
const module = await import(`./out/${variant}.mjs`);
console.log(JSON.stringify(module[bench]()));
