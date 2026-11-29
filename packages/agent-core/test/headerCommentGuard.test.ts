/**
 * Header-comment guard (2026-11-29). bandit-core:31b replaced a file's
 * license/doc header while editing the code under it (bench ag-holdout-09,
 * go-locate-ninja-comment). The edit tools now append a note naming what
 * disappeared; the edit itself still lands.
 */
import { describe, expect, it } from 'vitest';
import { applyEditTool, headerCommentRemovedNote, leadingCommentBlock, replaceRangeTool, writeFileTool } from '../src/tools/core-tools';
import type { ToolExecutionContext } from '../src/tools/tool-types';

const HEADER = [
  '// Copyright 2026 Burtson Labs',
  '// Licensed under Apache-2.0',
  '//',
  '// Package locate finds the ninja.',
  ''
].join('\n');
const CODE = ['package locate', '', 'func Find() string { return "ninja" }', ''].join('\n');

function fileCtx(files: Record<string, string>): ToolExecutionContext & { files: Record<string, string> } {
  return {
    files,
    workspaceRoot: '/ws',
    async readFile(p) {
      if (!(p in files)) {throw new Error(`ENOENT ${p}`);}
      return files[p];
    },
    async writeFile(p, c) { files[p] = c; },
    async listFiles() { return []; },
    async searchCode() { return ''; },
    async runCommand() { return { stdout: '', stderr: '', exitCode: 0 }; },
    hasFileBeenRead: () => true
  };
}

describe('leadingCommentBlock', () => {
  it('reads line comments, block comments, shebangs and docstrings', () => {
    expect(leadingCommentBlock(HEADER + CODE, 'x.go')).toHaveLength(4);
    expect(leadingCommentBlock('#!/usr/bin/env python3\n"""Module doc.\n\nMore."""\nimport os\n', 'x.py')).toHaveLength(3);
    expect(leadingCommentBlock('/* a\n * b\n */\nconst x = 1;\n', 'x.ts')).toHaveLength(3);
    expect(leadingCommentBlock('const x = 1; // not a header\n', 'x.ts')).toHaveLength(0);
  });

  it('knows markdown headings and JSON are not comments', () => {
    expect(leadingCommentBlock('# Title\n## Sub\ntext', 'README.md')).toHaveLength(0);
    expect(leadingCommentBlock('{\n  "a": 1\n}', 'x.json')).toHaveLength(0);
  });
});

describe('headerCommentRemovedNote', () => {
  it('fires when most of a header is gone and stays quiet when it is kept or merely reworded a little', () => {
    expect(headerCommentRemovedNote(HEADER + CODE, CODE, 'x.go')).toMatch(/removed 4 of the 4 lines/);
    expect(headerCommentRemovedNote(HEADER + CODE, HEADER + CODE.replace('ninja', 'ronin'), 'x.go')).toBeUndefined();
    const oneLineChanged = HEADER.replace('finds the ninja', 'finds the ronin') + CODE;
    expect(headerCommentRemovedNote(HEADER + CODE, oneLineChanged, 'x.go')).toBeUndefined();
    // A one-line header is too small to be a header block.
    expect(headerCommentRemovedNote('// x\nconst a = 1;', 'const a = 1;', 'x.ts')).toBeUndefined();
  });
});

describe('edit tools report a dropped header', () => {
  it('apply_edit', async () => {
    const ctx = fileCtx({ '/ws/locate.go': HEADER + CODE });
    const r = await applyEditTool.execute({ path: 'locate.go', find: HEADER + 'package locate', replace: 'package locate' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(r.output).toMatch(/NOTE: this edit removed 4 of the 4 lines of the file's leading comment block/);
    expect(ctx.files['/ws/locate.go']).toBe(CODE);
  });

  it('replace_range', async () => {
    const ctx = fileCtx({ '/ws/locate.go': HEADER + CODE });
    const r = await replaceRangeTool.execute({ path: 'locate.go', start_line: '1', end_line: '5', content: 'package locate' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(r.output).toMatch(/leading comment block/);
  });

  it('write_file overwrite, but not a new file or a kept header', async () => {
    const ctx = fileCtx({ '/ws/locate.go': HEADER + CODE });
    const dropped = await writeFileTool.execute({ path: 'locate.go', content: CODE }, ctx);
    expect(dropped.output).toMatch(/leading comment block/);
    const kept = await writeFileTool.execute({ path: 'locate.go', content: HEADER + CODE }, ctx);
    expect(kept.output).not.toMatch(/leading comment block/);
    const fresh = await writeFileTool.execute({ path: 'new.go', content: CODE }, ctx);
    expect(fresh.output).not.toMatch(/leading comment block/);
  });
});
