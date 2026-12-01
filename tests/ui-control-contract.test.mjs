import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Every .tsx file under src/, so controls moved out of App.tsx stay covered.
function tsxFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(fullPath);
    return entry.name.endsWith(".tsx") ? [fullPath] : [];
  });
}

const sourceFiles = tsxFiles(path.join(rootDir, "src")).map((fullPath) => {
  const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/");
  return ts.createSourceFile(relPath, fs.readFileSync(fullPath, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
});

function attribute(sourceFile, openingElement, name) {
  return openingElement.attributes.properties.find(
    (candidate) => ts.isJsxAttribute(candidate) && candidate.name.getText(sourceFile) === name,
  );
}

function location(sourceFile, node) {
  return `${sourceFile.fileName}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}`;
}

function openingElementsNamed(sourceFile, tagName) {
  const found = [];
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (opening.tagName.getText(sourceFile) === tagName) found.push(opening);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

test("every native ClassLoop button has an action contract", () => {
  let buttonCount = 0;
  const deadButtons = [];

  for (const sourceFile of sourceFiles) {
    for (const opening of openingElementsNamed(sourceFile, "button")) {
      buttonCount += 1;
      const onClick = attribute(sourceFile, opening, "onClick");
      const type = attribute(sourceFile, opening, "type")?.initializer?.getText(sourceFile) ?? "";
      const disabled = attribute(sourceFile, opening, "disabled");
      const hasAction = Boolean(onClick) || /submit/.test(type) || Boolean(disabled);
      if (!hasAction) deadButtons.push(location(sourceFile, opening));
      if (onClick) {
        assert.doesNotMatch(
          onClick.getText(sourceFile),
          /=>\s*\{\s*\}/,
          `Button at ${location(sourceFile, opening)} has an empty click handler.`,
        );
      }
    }
  }

  assert.ok(buttonCount > 0, "The scan should find the ClassLoop buttons under src/.");
  assert.deepEqual(deadButtons, [], `Buttons without onClick, submit behavior, or an intentional disabled state: ${deadButtons.join(", ")}`);
});

test("every native ClassLoop link has a real destination", () => {
  let linkCount = 0;
  const missingDestinations = [];

  for (const sourceFile of sourceFiles) {
    for (const opening of openingElementsNamed(sourceFile, "a")) {
      linkCount += 1;
      const href = attribute(sourceFile, opening, "href");
      if (!href) {
        missingDestinations.push(location(sourceFile, opening));
        continue;
      }
      assert.doesNotMatch(
        href.getText(sourceFile),
        /javascript:|href\s*=\s*["']#["']/i,
        `Link at ${location(sourceFile, opening)} uses a placeholder or unsafe destination.`,
      );
    }
  }

  assert.ok(linkCount > 0, "The scan should find the ClassLoop links under src/.");
  assert.deepEqual(missingDestinations, [], `Links without href: ${missingDestinations.join(", ")}`);
});
