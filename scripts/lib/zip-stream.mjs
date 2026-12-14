import { createRequire } from 'node:module';
import readline from 'node:readline';

const requireBackendDependency = createRequire(new URL('../../backend/package.json', import.meta.url));
const yauzl = requireBackendDependency('yauzl');

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, zip) => {
      if (err) reject(err);
      else resolve(zip);
    });
  });
}

/** Lê todas as entradas de um ZIP em streaming, sem depender de `unzip` do sistema. */
export async function streamZipLines(zipPath, onLine) {
  const zip = await openZip(zipPath);
  return new Promise((resolve, reject) => {
    let count = 0;
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      zip.close();
      if (err) reject(err);
      else resolve(count);
    };

    zip.on('error', finish);
    zip.on('end', () => finish());
    zip.on('entry', (entry) => {
      if (entry.fileName.endsWith('/')) {
        zip.readEntry();
        return;
      }

      zip.openReadStream(entry, (err, stream) => {
        if (err) return finish(err);
        stream.setEncoding('latin1');
        const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
        let stopRequested = false;
        lines.on('line', (line) => {
          if (!line) return;
          count += 1;
          try {
            if (onLine(line, count) === false) {
              stopRequested = true;
              lines.close();
              stream.destroy();
            }
          } catch (lineError) {
            finish(lineError);
          }
        });
        lines.on('close', () => {
          if (settled) return;
          if (stopRequested) finish();
          else zip.readEntry();
        });
        stream.on('error', finish);
      });
    });

    zip.readEntry();
  });
}
