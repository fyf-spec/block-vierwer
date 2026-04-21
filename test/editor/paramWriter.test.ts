import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  applyTextReplacement,
  extractRangeText,
  validateParamUpdate,
} from '../../src/editor/paramWriter';
import { parseBlocks } from '../../src/parser/blockParser';

const samplePath = path.resolve(__dirname, '../../samples/sample_model.py');

describe('paramWriter', () => {
  test('updates a numeric literal parameter and preserves parser validity', async () => {
    const source = await fs.readFile(samplePath, 'utf8');
    const model = await parseBlocks(source, samplePath);
    const transformer = model.blocks.find(
      (block) => block.className === 'TransformerBlock'
    );
    const dropout = transformer?.params.find((param) => param.name === 'dropout');

    expect(dropout).toBeDefined();

    const validation = validateParamUpdate(dropout!, '0.2');
    expect(validation).toEqual({ ok: true, replacement: '0.2' });

    const updatedSource = applyTextReplacement(
      source,
      dropout!.valueRange!,
      validation.ok ? validation.replacement : ''
    );
    const updatedModel = await parseBlocks(updatedSource, samplePath);
    const updatedDropout = updatedModel.blocks
      .find((block) => block.className === 'TransformerBlock')
      ?.params.find((param) => param.name === 'dropout');

    expect(updatedDropout?.currentValue).toBe('0.2');
  });

  test('rejects type-incompatible updates', async () => {
    const source = await fs.readFile(samplePath, 'utf8');
    const model = await parseBlocks(source, samplePath);
    const transformer = model.blocks.find(
      (block) => block.className === 'TransformerBlock'
    );
    const dropout = transformer?.params.find((param) => param.name === 'dropout');

    expect(validateParamUpdate(dropout!, 'hello')).toEqual({
      ok: false,
      message: 'Parameter "dropout" expects a numeric literal.',
    });
  });

  test('extracts the exact source text for a parameter literal range', async () => {
    const source = await fs.readFile(samplePath, 'utf8');
    const model = await parseBlocks(source, samplePath);
    const vocabSize = model.blocks
      .find((block) => block.className === 'GPTModel')
      ?.params.find((param) => param.name === 'vocab_size');

    expect(extractRangeText(source, vocabSize!.valueRange!)).toBe('50257');
  });
});
