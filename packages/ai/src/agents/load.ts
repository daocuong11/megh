/**
 * Load a provider SDK the app installs itself (an optional peer), from the
 * app's folder first. Throws a clear "install it" error when it's missing.
 */
export function loadPeer(id: string, what: string): any {
  let resolved: string;
  try {
    resolved = require.resolve(id, { paths: [process.cwd(), __dirname] });
  } catch {
    throw new Error(`[Megh] ${what} needs the ${id} package: npm install ${id}`);
  }
  return require(resolved);
}
