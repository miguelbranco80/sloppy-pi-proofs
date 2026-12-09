// Read-only Node 24 ESM loader that resolves @earendil-works/* workspace packages directly
// to their TypeScript sources under PI_ROOT/packages/ without installing dependencies
// or modifying the upstream checkout.
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_PI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../pi");
export const PI_ROOT = process.env.PI_ROOT || DEFAULT_PI_ROOT;

let installed = false;

export function installPiLoader() {
	if (installed) return;
	installed = true;
	const pkgsDir = path.join(PI_ROOT, "packages");
	const specMap = new Map();
	for (const entry of fs.readdirSync(pkgsDir)) {
		const pkgJsonPath = path.join(pkgsDir, entry, "package.json");
		if (!fs.existsSync(pkgJsonPath)) continue;
		const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
		if (!pkg.name || !pkg.exports) continue;
		for (const [sub, target] of Object.entries(pkg.exports)) {
			const src = typeof target === "string" ? target : target?.source;
			if (!src) continue;
			const spec = sub === "." ? pkg.name : pkg.name + sub.slice(1);
			specMap.set(spec, path.resolve(pkgsDir, entry, src));
		}
	}
	registerHooks({
		resolve(specifier, context, nextResolve) {
			const hit = specMap.get(specifier);
			if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
}
