import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { publishDirectory } from "../scripts/publish-distribution.mjs";

const [staged, destination, signals, lateAsset] = process.argv.slice(2);
if (!staged || !destination || !signals || !lateAsset) {
    throw new Error("Expected staged distribution, destination, signal directory, and late browser asset.");
}

const gates = new Map([
    [path.join(destination, "web", lateAsset), "asset"],
    [path.join(destination, "version.json"), "version"],
]);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const rename = fs.renameSync;
fs.renameSync = (source, target) => {
    const gate = gates.get(String(target));
    if (gate) {
        fs.writeFileSync(path.join(signals, `${gate}.waiting`), "");
        const deadline = Date.now() + 30_000;
        while (!fs.existsSync(path.join(signals, `${gate}.release`))) {
            if (Date.now() >= deadline) throw new Error(`Publication gate ${gate} was not released.`);
            Atomics.wait(sleeper, 0, 0, 25);
        }
    }
    rename(source, target);
};
syncBuiltinESMExports();
try {
    publishDirectory(staged, destination);
} finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
}
