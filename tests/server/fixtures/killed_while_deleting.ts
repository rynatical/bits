/**
 * Runs as a process of its own: deletes something as a signed-in person and dies, like in a power
 * cut, at the moment the first file should go.
 * Arguments: data folder, cookie, method, path, body
 */
import request from 'supertest';
import { createBitsServer } from '../../../server/app.ts';

const [dataDir, cookie, method, url, body] = process.argv.slice(2);
const srv = createBitsServer({ dataDir, pushOffline: true });
srv.storage.deleteMedia = async () => void process.kill(process.pid, 'SIGKILL');
const res = await request(srv.app)[method as 'delete'](url).set('Cookie', cookie).send(JSON.parse(body));
console.log(`Still alive after ${res.status} ${res.text}`);
process.exit(1);
