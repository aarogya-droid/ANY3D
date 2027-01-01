/** The official 3MF library ships without types. Only the tests use it. */
declare module "@3mfconsortium/lib3mf" {
  const load: () => Promise<any>;
  export default load;
}
