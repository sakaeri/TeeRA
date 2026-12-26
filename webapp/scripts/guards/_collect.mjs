// ページが返した画面の部品をたどり、渡している文字・数字を全部集める。サーバーで動く部品は実際に動かす
export async function collect(node, out, seen, at) {
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "symbol" || typeof node === "function") return;
  if (typeof node === "string" || typeof node === "number") return void out.push([String(node), at]);
  if (typeof node !== "object" || seen.has(node)) return;
  seen.add(node);
  if (typeof node.then === "function") return collect(await node, out, seen, at);
  if (node instanceof Date) return;
  const name = node.$$typeof ? (typeof node.type === "string" ? "" : (node.type?.name ?? "")) : "";
  if (node.$$typeof && typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") return collect(await node.type(node.props), out, seen, name);
  if (node instanceof Map) return collect([...node.entries()], out, seen, at);
  if (node instanceof Set) return collect([...node], out, seen, at);
  if (Array.isArray(node)) {
    for (const v of node) await collect(v, out, seen, at);
    return;
  }
  for (const [k, v] of Object.entries(node.$$typeof ? node.props : node)) await collect(v, out, seen, k === "children" ? at : `${name || at}.${k}`.slice(-90));
}
