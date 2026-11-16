/* SPDX-License-Identifier: GPL-3.0-or-later */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const [directory, output, ...extra] = process.argv.slice(2);
if (!directory || !output || extra.length) {
    console.error("Usage: node scripts/tauri/vencord-contract.mjs <vencord-files-directory> <output.json>");
    process.exit(1);
}

const artifacts = ["vencordDesktopMain.js", "vencordDesktopPreload.js", "vencordDesktopRenderer.js", "vencordDesktopRenderer.css"];
const maps = artifacts.slice(0, 3).map(name => `${name}.map`);
const hash = data => createHash("sha256").update(data).digest("hex");
const contents = new Map();
for (const name of [...artifacts, ...maps]) contents.set(name, await readFile(path.join(directory, name)));
const hashes = Object.fromEntries([...contents].map(([name, data]) => [name, hash(data)]));
const extractorHash = hash(await readFile(fileURLToPath(import.meta.url)));
if ([...contents.keys()].some(name => path.resolve(directory, name) === path.resolve(output))) throw new Error("Output must not overwrite an input file");
try {
    const cached = JSON.parse(await readFile(output, "utf8"));
    if (cached.schemaVersion === 1 && cached.extractorHash === extractorHash && JSON.stringify(cached.hashes) === JSON.stringify(hashes)) process.exit(0);
} catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
}
const sourceMap = name => JSON.parse(contents.get(name).toString("utf8"));
const preloadMap = sourceMap(maps[1]);
const mainMap = sourceMap(maps[0]);
function source(map, suffix) {
    const indices = map.sources.flatMap((name, i) => name.endsWith(suffix) ? [i] : []);
    if (indices.length !== 1 || typeof map.sourcesContent?.[indices[0]] !== "string") throw new Error(`Expected one source with content: ${suffix}`);
    return ts.createSourceFile(map.sources[indices[0]], map.sourcesContent[indices[0]], ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}
function walk(node, fn) { fn(node); ts.forEachChild(node, child => walk(child, fn)); }
function nameOf(node) { return node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) ? node.text : null; }
function unwrap(node) {
    while (node && (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
    return node;
}
function signature(fn, sf) {
    return {
        parameters: fn.parameters.map(p => ({ name: p.name.getText(sf), type: p.type?.getText(sf) ?? null, optional: !!p.questionToken || !!p.initializer, rest: !!p.dotDotDotToken })),
        returnType: fn.type?.getText(sf) ?? null
    };
}
const enumFile = source(mainMap, "/shared/IpcEvents.ts");
const channels = {};
walk(enumFile, node => {
    if (!ts.isEnumDeclaration(node) || node.name.text !== "IpcEvents") return;
    for (const member of node.members) {
        const name = nameOf(member.name);
        if (!name || !member.initializer || !ts.isStringLiteralLike(member.initializer)) throw new Error("Unsupported IpcEvents member");
        channels[name] = member.initializer.text;
    }
});
if (!Object.keys(channels).length) throw new Error("IpcEvents enum not found");
function channel(node) {
    node = unwrap(node);
    if (node && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "IpcEvents") {
        const member = node.name.text;
        if (!(member in channels)) throw new Error(`Unknown IpcEvents member: ${member}`);
        return { member, value: channels[member] };
    }
    return null;
}
const facade = source(preloadMap, "/src/VencordNative.ts");
const methods = [];
let dynamic = false;
walk(facade, node => {
    if (!ts.isExportAssignment(node)) return;
    const root = unwrap(node.expression);
    if (!ts.isObjectLiteralExpression(root)) throw new Error("Unsupported VencordNative default export");
    for (const category of root.properties) {
        const categoryName = nameOf(category.name);
        if (!categoryName || !ts.isPropertyAssignment(category)) continue;
        const object = unwrap(category.initializer);
        if (!ts.isObjectLiteralExpression(object)) {
            if (categoryName === "pluginHelpers") dynamic = true;
            continue;
        }
        for (const prop of object.properties) {
            const methodName = nameOf(prop.name);
            const fn = ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) ? unwrap(prop.initializer) : null;
            if (!methodName || !fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn))) continue;
            const calls = [];
            walk(fn.body, call => {
                if (!ts.isCallExpression(call)) return;
                const callee = call.expression;
                let kind = null;
                if (ts.isIdentifier(callee) && callee.text === "invoke") kind = "invoke";
                if (ts.isIdentifier(callee) && callee.text === "sendSync") kind = "sync";
                if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "ipcRenderer") {
                    kind = ({ invoke: "invoke", sendSync: "sync", on: "event", once: "event", send: "send" })[callee.name.text] ?? null;
                }
                if (!kind) return;
                const ipc = channel(call.arguments[0]);
                if (ipc) calls.push({ kind, ...ipc });
            });
            const sig = signature(fn, facade);
            if (!sig.returnType && calls.length === 1 && calls[0].kind !== "event") {
                walk(fn.body, call => {
                    if (!sig.returnType && ts.isCallExpression(call) && channel(call.arguments[0])?.member === calls[0].member && call.typeArguments?.length) {
                        const type = call.typeArguments[0].getText(facade);
                        sig.returnType = calls[0].kind === "invoke" ? `Promise<${type}>` : type;
                    }
                });
            }
            methods.push({ category: categoryName, name: methodName, ...sig, calls });
        }
    }
});
if (!methods.length || !dynamic) throw new Error("VencordNative facade or dynamic pluginHelpers not found");
const handlers = [];
for (let i = 0; i < mainMap.sources.length; i++) {
    const name = mainMap.sources[i];
    if (!name.includes("/src/main/") || !/\.tsx?$/.test(name) || typeof mainMap.sourcesContent?.[i] !== "string") continue;
    const sf = ts.createSourceFile(name, mainMap.sourcesContent[i], ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    walk(sf, node => {
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
        const callee = node.expression;
        if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "ipcMain" || !["handle", "handleOnce", "on", "once"].includes(callee.name.text)) return;
        const ipc = channel(node.arguments[0]);
        if (ipc) handlers.push({ ...ipc, registration: callee.name.text, source: name, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    });
}
const pluginRegistration = source(mainMap, "/src/main/ipcPlugins.ts");
let channelPattern = null;
walk(pluginRegistration, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "key" && node.initializer && ts.isTemplateExpression(node.initializer)) {
        channelPattern = node.initializer.getText(pluginRegistration).slice(1, -1);
    }
});
if (!channelPattern) throw new Error("Dynamic plugin channel pattern not found");
const pluginMap = source(mainMap, "import-natives:~pluginNatives");
const imports = new Map();
const plugins = [];
walk(pluginMap, node => {
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamespaceImport(node.importClause.namedBindings) && ts.isStringLiteral(node.moduleSpecifier)) imports.set(node.importClause.namedBindings.name.text, node.moduleSpecifier.text);
    if (!ts.isExportAssignment(node) || !ts.isObjectLiteralExpression(node.expression)) return;
    for (const prop of node.expression.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.initializer)) continue;
        const plugin = nameOf(prop.name), imported = imports.get(prop.initializer.text);
        if (!plugin || !imported) continue;
        const suffix = `/src/${imported.replace(/^\.\//, "")}.ts`;
        const sf = source(mainMap, suffix);
        const exports = [];
        for (const statement of sf.statements) {
            if (!statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
            if (ts.isFunctionDeclaration(statement) && statement.name) exports.push({ name: statement.name.text, ...signature(statement, sf) });
            if (ts.isVariableStatement(statement)) for (const decl of statement.declarationList.declarations) {
                const fn = unwrap(decl.initializer);
                if (ts.isIdentifier(decl.name) && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) exports.push({ name: decl.name.text, ...signature(fn, sf) });
            }
        }
        plugins.push({ name: plugin, source: sf.fileName, methods: exports });
    }
});
const contract = { schemaVersion: 1, extractorHash, hashes, channels, methods, pluginHelpers: { dynamic, discovery: "GET_PLUGIN_IPC_METHOD_MAP", channelPattern, plugins }, handlers };
await writeFile(output, `${JSON.stringify(contract, null, 2)}\n`);
