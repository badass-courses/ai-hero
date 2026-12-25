// @ts-nocheck: untyped Node operator tooling, covered by rig.test.mjs; not app code.
// Every rig uses the same database user, password and name, so those can't tell
// one clone's database from another's. A Docker database is tied to its clone by
// the Compose project; one from local-db.mjs is tied by this record.
import { clone, owner, slot } from './safety.mjs'

const quote = value => `'${value.replace(/[\\']/g, '\\$&')}'`
const MISSING = ['ER_BAD_DB_ERROR', 'ER_NO_SUCH_TABLE', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR']

/** Run as the disposable server's admin. The rig's user can read the record, not change it. */
export async function claimDatabase(query) {
  // The rig's connections reach MySQL the way this one does, so from the same host.
  const [{ host }] = await query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS host")
  const user = `'rig'@${quote(host)}`
  await query('CREATE DATABASE commerce_rig')
  await query('CREATE DATABASE commerce_rig_owner')
  await query('CREATE TABLE commerce_rig_owner.record (owner VARCHAR(16) NOT NULL, clone TEXT NOT NULL)')
  await query(`INSERT INTO commerce_rig_owner.record VALUES (${quote(owner)}, ${quote(clone)})`)
  await query(`CREATE USER ${user} IDENTIFIED BY 'rig-local-only'`)
  await query(`GRANT ALL ON commerce_rig.* TO ${user}`)
  await query(`GRANT SELECT ON commerce_rig_owner.* TO ${user}`)
}

/** Throws unless this clone's local-db.mjs made the database that `query` reaches. */
export async function assertOwned(query) {
  const [record] = await query('SELECT owner, clone FROM commerce_rig_owner.record').catch(error => {
    if (MISSING.includes(error.code)) return []
    throw error
  })
  if (record?.owner === owner) return
  throw new Error(`Slot ${slot}'s database ${record ? `belongs to ${record.clone}` : 'has no owner record, so it was not made by this local-db.mjs'}; pick another RIG_SLOT`)
}
