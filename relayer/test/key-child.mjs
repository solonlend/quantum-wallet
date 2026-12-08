// TEST ONLY: loads a deliberately public fixture from a temporary file.
import { readSecretFile } from '../chain.mjs';
const secret=await readSecretFile(process.argv[2]);
console.log(`Test signing key loaded, length ${secret.length}`);
secret.fill(0);
process.send('ready');
setTimeout(()=>process.exit(0),10000);
