import { createClient, createDb } from '../db/client.ts';
import { resetOwnerAccess } from './enrol.ts';

const client = createClient();
const db = createDb(client);
try {
  const result = await resetOwnerAccess({ db });
  console.log(
    `owner access reset (removed ${result.credentialsRemoved} passkeys, ${result.sessionsRemoved} browser sessions); open the console to claim with a new passkey`,
  );
} finally {
  await client.close();
}
