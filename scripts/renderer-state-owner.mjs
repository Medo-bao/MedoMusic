import { basename } from "node:path";

// AppState.tracks is published by replacing the array. TrackChanges is the
// write boundary for individual records, including their playlist names.
const TRACK = Symbol("track");
const mutators = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "add", "delete", "set", "clear"]);
const STATE = Symbol("AppState");
function nameOf(node) {
  const key = node.property ?? node.key;
  return node.computed || key.type === "Literal" ? key.value ?? null : key.name;
}

export default function createStateOwnerRule(fieldsByModule) {
  const owners = new Map();
  for (const [file, fields] of Object.entries(fieldsByModule)) {
    for (const field of fields) {
      if (owners.has(field)) throw new Error(`Duplicate AppState writer for ${field} in ${owners.get(field)} and ${file}`);
      owners.set(field, basename(file));
    }
  }
  return { meta: { type: "problem", schema: [] }, create };

  function create(context) {
    const current = basename(context.filename);
    // Resolve bindings by scope, so renaming or destructuring a container still
    // checks its owner. A call that returns a copy (slice, filter, etc.) stops here.
    function fieldOf(node) {
      if (node?.type === "CallExpression") {
        if (node.callee.name === "trackById") return TRACK;
        if (node.callee.type === "MemberExpression" && ["at", "find", "findLast"].includes(nameOf(node.callee))
            && fieldOf(node.callee.object) === "tracks") return TRACK;
      }
      if (node?.type === "MemberExpression") {
        if (node.object.name === "window" && nameOf(node) === "AppState") return STATE;
        const parent = fieldOf(node.object);
        if (parent === STATE) return nameOf(node);
        if (parent === "tracks" && node.computed) return TRACK;
        if (parent === TRACK && nameOf(node) === "playlists") return TRACK;
      }
      if (node?.type !== "Identifier") return;
      if (node.name === "AppState") return STATE;
      for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const symbol = scope.set.get(node.name);
        if (!symbol) continue;
        const declaration = symbol.defs[0]?.node;
        // Only follow earlier initializers. This also terminates cyclic aliases.
        if (declaration?.type !== "VariableDeclarator" || declaration.range[1] > node.range[0]) return;
        const loop = declaration.parent.parent;
        if (loop?.type === "ForOfStatement" && loop.right.range[1] <= node.range[0] && fieldOf(loop.right) === "tracks") return TRACK;
        const field = fieldOf(declaration.init);
        if (declaration.id.type === "Identifier") return field;
        if (field === STATE && declaration.id.type === "ObjectPattern") {
          const property = declaration.id.properties.find(item => item.value === symbol.identifiers[0]);
          if (property) return nameOf(property);
        }
        if (field === TRACK && declaration.id.type === "ObjectPattern" &&
            declaration.id.properties.some(item => item.value === symbol.identifiers[0] && nameOf(item) === "playlists")) return TRACK;
        return;
      }
    }
    function check(node, field) {
      const owner = owners.get(field);
      if (owner !== current) context.report({ node, message: owner
        ? `Only ${owner} can change AppState.${field}.`
        : `AppState.${field ?? "[dynamic]"} has no declared writer.` });
    }
    function checkContainer(node, field) {
      if (field === "tracks") context.report({ node, message: "Publish a new AppState.tracks array when changing library membership or order." });
      else if (field === TRACK) context.report({ node, message: "Use TrackChanges to update a library record." });
      else if (field !== undefined) check(node, field);
    }
    function write(target) {
      if (target?.type !== "MemberExpression") return;
      const field = fieldOf(target.object);
      if (field === STATE) return check(target, nameOf(target));
      if (field === "audio") check(target, "audio." + nameOf(target));
      else checkContainer(target, field);
    }
    return {
      AssignmentExpression: node => write(node.left),
      UpdateExpression: node => write(node.argument),
      "UnaryExpression[operator='delete']": node => write(node.argument),
      CallExpression({ callee, arguments: args }) {
        if (callee.type !== "MemberExpression") return;
        const method = nameOf(callee);
        if (callee.object.name === "Object" && method === "assign") {
          const target = fieldOf(args[0]);
          if (target === STATE) {
            for (const source of args.slice(1)) {
              if (source.type !== "ObjectExpression") check(source, null);
              else for (const item of source.properties) check(item, item.type === "Property" ? nameOf(item) : null);
            }
          } else checkContainer(callee, target);
          return;
        }
        const field = fieldOf(callee.object);
        if (field === "audio") {
          if (["play", "pause", "load"].includes(method)) check(callee, "audio." + method);
          if (["setAttribute", "removeAttribute"].includes(method) && args[0]?.value === "src") check(callee, "audio.src");
        } else if (mutators.has(method) && field !== STATE) checkContainer(callee, field);
      }
    };
  }
}
