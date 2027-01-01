// Cloudflare compiles .wasm imports ahead of time and hands over a ready module.
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
declare module "*.html" {
  const text: string;
  export default text;
}
