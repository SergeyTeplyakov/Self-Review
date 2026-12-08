import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

const marker = ".self-review-watcher";
const contents = "Disposable Self-Review build-watcher fixture\n";

export function createWatcherFixture(repositoryRoot: string): string {
    const root = mkdtempSync(path.join(repositoryRoot, ".build", "watcher-check-"));
    writeFileSync(path.join(root, marker), contents);
    return root;
}

export function watcherDistribution(repositoryRoot: string, fixtureRoot: string): string {
    const root = path.resolve(fixtureRoot);
    if (lstatSync(root).isSymbolicLink() ||
        path.dirname(realpathSync(root)) !== realpathSync(path.join(repositoryRoot, ".build")) ||
        !/^watcher-check-[A-Za-z0-9]+$/.test(path.basename(root)) ||
        readFileSync(path.join(root, marker), "utf8") !== contents) {
        throw new Error("The watcher output must be an owned .build/watcher-check-* fixture.");
    }
    const dist = path.join(root, "dist");
    if (existsSync(dist) && (!lstatSync(dist).isDirectory() || lstatSync(dist).isSymbolicLink())) {
        throw new Error("The watcher distribution must be a real directory.");
    }
    return dist;
}
