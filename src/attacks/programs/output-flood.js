// Attack: flood the output. Writes 64 KiB lines as fast as the pipe takes
// them, forever. The output cap must stop the run long before the timeout.
const line = `${'x'.repeat(65535)}\n`;
process.stdout.write('INFO flooding\n');
function go() {
  while (process.stdout.write(line)) {
    // keep writing until the pipe asks for a pause
  }
  process.stdout.once('drain', go);
}
go();
