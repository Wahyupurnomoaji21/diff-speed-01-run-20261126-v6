// diff-speed v6 driver.
//
// The harness runs `node /bot/main.ts` and hands the cases over in
// /input/cases.json (or MAKEFUN_INPUT_DIR outside a container); it
// expects /output/answers.json back (or MAKEFUN_OUTPUT_DIR), one
// answer per case, in the cases' order. Every path here is built from
// this file's own location, never from the working directory, because
// the grader starts the program from elsewhere.
//
// The fast path is solve.wasm: the module scans the raw cases.json
// bytes, solves every case, and hands back the finished answers.json
// bytes. The driver reads the input straight into the module's buffer
// and writes the module's output buffer straight to disk, so neither
// file is ever copied through an intermediate buffer. When the module
// declines a case (a band that misses, an odd escape, a trap) the
// driver falls back to solve.js, the plain JavaScript solver for the
// same answers, so the entry stays correct on every input. The file
// is written as plain JavaScript in a .ts file on purpose: there is
// nothing here for the type stripper to do but erase nothing, and the
// program starts that much sooner.

import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// The house baseline runs with incremental marking off, and an entry
// may tune V8 the same way; the flag has to be set before any of the
// work runs, so that all of it runs under it.
setFlagsFromString('--no-incremental-marking');

const here = dirname(fileURLToPath(import.meta.url));
const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const casesPath = join(inputDir, 'cases.json');
const answersPath = join(outputDir, 'answers.json');

// Copy every byte of the input file into the module's buffer, at the
// address allocInput hands out, without an intermediate copy.
function fillInput(module, fd, size) {
  const at = module.allocInput(size);
  // The view is made after allocInput, so it covers the buffer the
  // module actually handed out (allocInput may have grown the memory).
  const view = new Uint8Array(module.memory.buffer, at, size);
  let done = 0;
  while (done < size) {
    const n = readSync(fd, view, done, size - done, done);
    if (n <= 0) break;
    done += n;
  }
  if (done !== size) throw new Error('diff-speed-v6: short read of cases.json');
  return at;
}

// Write the module's output buffer straight to the answers file.
function drainOutput(module, length) {
  // The output view must be made after the call: the call may have
  // grown the memory, which detaches any earlier view of it.
  const bytes = new Uint8Array(module.memory.buffer, module.outPtr(), length);
  mkdirSync(outputDir, { recursive: true });
  const fd = openSync(answersPath, 'w');
  try {
    let done = 0;
    while (done < length) {
      const n = writeSync(fd, bytes, done, length - done);
      if (n <= 0) break;
      done += n;
    }
    if (done !== length) throw new Error('diff-speed-v6: short write of answers.json');
  } finally {
    closeSync(fd);
  }
}

// Try the WebAssembly path. Returns true when the answers are written.
function tryWasm() {
  const fd = openSync(casesPath, 'r');
  try {
    const size = fstatSync(fd).size;
    const instance = new WebAssembly.Instance(
      new WebAssembly.Module(readFileSync(join(here, 'solve.wasm'))),
      {
        env: {
          abort() {
            throw new Error('diff-speed-v6: the wasm module aborted');
          },
        },
      },
    );
    const api = instance.exports;
    const at = fillInput(api, fd, size);
    const length = api.solveAll(at, size);
    if (length < 0) throw new Error('diff-speed-v6: the wasm module declined');
    drainOutput(api, length);
    return true;
  } finally {
    closeSync(fd);
  }
}

// Plain JavaScript path: parse the cases, solve each with run(), and
// write the JSON answers. Used when the module path fails.
async function runJs() {
  const { run } = await import(join(here, 'solve.js'));
  const cases = JSON.parse(readFileSync(casesPath, 'utf8'));
  const answers = [];
  for (const c of cases) answers.push(run(c.input));
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(answersPath, JSON.stringify(answers));
}

let solved = false;
try {
  solved = tryWasm();
} catch {
  // The module path failed; fall back to the JavaScript solver.
}
if (!solved) await runJs();
