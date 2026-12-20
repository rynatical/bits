import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');

/** Every text in a source file: strings, templates and words between tags. Comments are not part of it. */
function textsIn(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function filesIn(folder: string, wanted: RegExp): string[] {
  return fs
    .readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => wanted.test(name))
    .map((name) => path.join(root, folder, name));
}

const DASH = /[—–]|&[mn]dash;/;

describe('texts a person can see', () => {
  it('have no long dashes', () => {
    // The Daily Prompt's questions and its notification have their own tests
    const code = [...filesIn('src', /\.tsx?$/), ...filesIn('server', /\.ts$/), ...filesIn('public', /\.js$/)].filter(
      (file) => path.basename(file) !== 'promptScheduler.ts'
    );
    expect(code.length).toBeGreaterThan(40);
    const pages = [path.join(root, 'index.html'), ...filesIn('public', /\.(webmanifest|json|html)$/)];

    const withDash = [
      ...code.flatMap((file) => textsIn(file).map((text) => [file, text])),
      ...pages.map((file) => [file, fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '')]),
    ]
      .filter(([, text]) => DASH.test(text))
      .map(([file, text]) => `${path.relative(root, file)}: ${text.trim().replace(/\s+/g, ' ').slice(0, 100)}`);
    expect(withDash).toEqual([]);
  });
});
