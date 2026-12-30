import { createFixtureSite } from './site.js';

const host = await createFixtureSite().listen(4173);
console.log(`Fixture shop on http://${host} (login demo / demo)`);
