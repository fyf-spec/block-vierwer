import * as path from 'node:path';
import * as TreeSitter from 'web-tree-sitter';

let pythonParserPromise: Promise<TreeSitter.Parser> | undefined;

async function createPythonParser(): Promise<TreeSitter.Parser> {
  await TreeSitter.Parser.init();

  const parser = new TreeSitter.Parser();
  const languagePath = require.resolve(
    'tree-sitter-wasms/out/tree-sitter-python.wasm'
  );
  const language = await TreeSitter.Language.load(path.resolve(languagePath));

  parser.setLanguage(language);
  return parser;
}

export async function getPythonParser(): Promise<TreeSitter.Parser> {
  if (!pythonParserPromise) {
    pythonParserPromise = createPythonParser();
  }

  return pythonParserPromise;
}

export async function parsePythonSource(
  sourceCode: string
): Promise<TreeSitter.Tree> {
  const parser = await getPythonParser();
  const tree = parser.parse(sourceCode);
  if (!tree) {
    throw new Error('Tree-sitter failed to parse the Python source.');
  }

  return tree;
}
