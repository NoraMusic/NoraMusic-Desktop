import { startGuestRunner } from './guestRunner';

const port = process.parentPort;
if (!port) throw Error('Plugin runner requires an Electron utility process');
const receive = startGuestRunner((message) => port.postMessage(message));
port.on('message', (event) => receive(event.data));
