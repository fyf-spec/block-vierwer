import { BlockParam, SourceRange } from '../parser/types';

const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

export type ParamUpdateValidation =
  | { ok: true; replacement: string }
  | { ok: false; message: string };

export function validateParamUpdate(
  param: BlockParam,
  newValue: string
): ParamUpdateValidation {
  if (!param.editable || !param.valueRange) {
    return {
      ok: false,
      message: `Parameter "${param.name}" is read-only in the MVP editor.`,
    };
  }

  return validateCanvasParamValue(param, newValue);
}

export function validateCanvasParamValue(
  param: BlockParam,
  newValue: string
): ParamUpdateValidation {
  if (!param.editable) {
    return {
      ok: false,
      message: `Parameter "${param.name}" is read-only in the canvas editor.`,
    };
  }

  const trimmed = newValue.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: `Parameter "${param.name}" cannot be set to an empty value.`,
    };
  }

  switch (param.valueType) {
    case 'number':
      if (!NUMBER_RE.test(trimmed)) {
        return {
          ok: false,
          message: `Parameter "${param.name}" expects a numeric literal.`,
        };
      }
      return { ok: true, replacement: trimmed };

    case 'boolean': {
      const normalized = trimmed.toLowerCase();
      if (normalized !== 'true' && normalized !== 'false') {
        return {
          ok: false,
          message: `Parameter "${param.name}" expects True or False.`,
        };
      }
      return {
        ok: true,
        replacement: normalized === 'true' ? 'True' : 'False',
      };
    }

    case 'none': {
      const normalized = trimmed.toLowerCase();
      if (normalized !== 'none' && normalized !== 'null') {
        return {
          ok: false,
          message: `Parameter "${param.name}" expects None.`,
        };
      }
      return { ok: true, replacement: 'None' };
    }

    case 'string':
      if (isQuotedPythonString(trimmed)) {
        return { ok: true, replacement: trimmed };
      }
      return { ok: true, replacement: JSON.stringify(trimmed) };

    case 'expression':
    default:
      return {
        ok: false,
        message: `Parameter "${param.name}" uses a non-literal default value and cannot be edited safely.`,
      };
  }
}

export function applyTextReplacement(
  source: string,
  range: SourceRange,
  replacement: string
): string {
  const offsets = sourceRangeToOffsets(source, range);
  return `${source.slice(0, offsets.start)}${replacement}${source.slice(offsets.end)}`;
}

export function extractRangeText(source: string, range: SourceRange): string {
  const offsets = sourceRangeToOffsets(source, range);
  return source.slice(offsets.start, offsets.end);
}

export function sourceRangeToOffsets(
  source: string,
  range: SourceRange
): { start: number; end: number } {
  const lineStarts = getLineStartOffsets(source);
  const startLineIndex = range.startLine - 1;
  const endLineIndex = range.endLine - 1;

  if (
    startLineIndex < 0 ||
    endLineIndex < 0 ||
    startLineIndex >= lineStarts.length ||
    endLineIndex >= lineStarts.length
  ) {
    throw new Error('Parameter source range is outside the current document.');
  }

  const start = lineStarts[startLineIndex] + range.startCol;
  const end = lineStarts[endLineIndex] + range.endCol;

  if (start > end || end > source.length) {
    throw new Error('Parameter source range produced invalid offsets.');
  }

  return { start, end };
}

function getLineStartOffsets(source: string): number[] {
  const starts = [0];

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') {
      starts.push(index + 1);
    }
  }

  return starts;
}

function isQuotedPythonString(value: string): boolean {
  return (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith('\'') && value.endsWith('\''))
  );
}
