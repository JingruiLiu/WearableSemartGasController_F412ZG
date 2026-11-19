// The store keeps every series in time order even when older samples arrive after newer ones
// (page connect: history and the first live batch can cross). Bug seen 2026-10-20 as a line
// jumping back across the plot.
const { Store } = await import(process.argv[2]);
const s = new Store();
s.add("tcp", { A: [[300, 400], [3, 4]] });        // live batch first...
s.add("tcp", { A: [[100, 200], [1, 2]] });        // ...then the older history
s.add("tcp", { A: [[500], [5]] });
const a = s.get("tcp", "A");
if (JSON.stringify(a.t) !== "[100,200,300,400,500]" || JSON.stringify(a.v) !== "[1,2,3,4,5]") {
  throw new Error(`out of order: ${JSON.stringify(a)}`);
}
console.log("ok");
