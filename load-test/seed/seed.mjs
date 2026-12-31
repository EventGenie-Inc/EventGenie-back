// Seeds the load test's database from nothing, every time (EG-80): drops and
// recreates it, applies the repo's migrations, then bulk-inserts with SQL.
// Runs in its own container (docker compose run seed); refuses any host but
// the stack's own Postgres.
//
//   SEED_SOLD=none        Stadium Night on sale, nothing sold (scenario A)
//   SEED_SOLD=100-left    94,500 sold, 100 General left (scenario B)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL_LOAD_TEST ?? '');
if (process.env.LOAD_TEST !== '1' || url.hostname !== 'postgres') throw new Error('The seed only runs on the load-test Postgres container.');
const sold = process.env.SEED_SOLD ?? 'none';
if (!['none', '100-left'].includes(sold)) throw new Error(`SEED_SOLD: ${sold}?`);
const started = Date.now();
const log = (m) => console.log(`[seed ${((Date.now() - started) / 1000).toFixed(1)}s] ${m}`);

const admin = new URL(url);
admin.pathname = '/postgres';
let c = new pg.Client({ connectionString: admin.toString() });
await c.connect();
await c.query('DROP DATABASE IF EXISTS evelope WITH (FORCE)');
await c.query('CREATE DATABASE evelope');
await c.end();
execFileSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: ['ignore', 'ignore', 'inherit'] });
log('migrations applied');

c = new pg.Client({ connectionString: url.toString() });
await c.connect();
const q = (sql, params) => c.query(sql, params);
await q('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
await q('SET synchronous_commit = off');
// Skips the per-row foreign-key triggers, for speed; the check at the end
// proves the rows still belong together.
await q('SET session_replication_role = replica');

const TERMS = /TERMS_VERSION = '([^']+)'/.exec(readFileSync('dist/modules/terms/terms.service.js', 'utf8'))[1];
const CAPACITY = 94_736; // FNB Stadium
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

await q(`INSERT INTO "CustomTier" ("id","name","smsEnabled","vendorMarketplace","memoryHubEnabled","guestExportEnabled","publicEventsEnabled",
    "paidTicketingEnabled","customRsvpFieldsEnabled","invitationDesignsEnabled","eventCalendarEnabled","publicEventsOnWebsite","ticketCommissionBps","updatedAt")
  VALUES ('lttierunlimited000000000','FNB Load Test unlimited',true,true,true,true,true,true,true,true,true,true,200,now())`);
await q(`INSERT INTO "Tenant" ("id","name","slug","email","subscriptionTier","customTierId","customTierAssignedAt","paystackSubaccountCode","paystackSubaccountStatus",
    "paystackSubaccountActiveSince","paystackAccountHolderName","paystackSettlementBankName","paystackAccountNumberLast4","updatedAt")
  VALUES ('ltorgfnb0000000000000000','FNB Load Test','fnb-load-test','fnb@loadtest.invalid','ELEVATE','lttierunlimited000000000',now(),'ACCT_loadtest','ACTIVE',now(),
    'FNB Load Test','Fake Bank','0000',now())`);

// Organisers and scanners. The scanners are Event Admins locked to the door
// event, as door staff would be.
const people = `(SELECT 'ltorganiser' || lpad(n::text, 13, '0') AS id, 'organiser' || n AS name, 'TENANT_ADMIN' AS role FROM generate_series(1, 5) n
  UNION ALL SELECT 'ltscanner' || lpad(n::text, 15, '0'), 'scanner' || n, 'EVENT_ADMIN' FROM generate_series(1, 100) n) p`;
await q(`INSERT INTO "User" ("id","tenantId","firebaseUid","email","username","role","updatedAt")
  SELECT id,'ltorgfnb0000000000000000',id,name || '@loadtest.invalid',name,role::"PlatformRole",now() FROM ${people}`);
await q(`INSERT INTO "TermsAcceptance" ("id","userId","version") SELECT 'terms' || id, id, $1 FROM ${people}`, [TERMS]);
const OWNER = 'ltorganiser0000000000001';

const event = async (key, name, shareToken, date, capacity, types) => {
  const id = `ltevent${key}`.padEnd(24, '0');
  const dayId = `ltday${key}`.padEnd(24, '0');
  await q(`INSERT INTO "Event" ("id","tenantId","createdByUserId","name","description","hostName","status","visibility","ticketing","shareToken","ticketRefundPolicy","createdBy","updatedBy","updatedAt")
    VALUES ($1,'ltorgfnb0000000000000000',$2,$3,'A stadium-sized night, for the load test.','FNB Load Test','PUBLISHED','PUBLIC','PAID',$4,'Refunds up to 7 days before the event.',$2,$2,now())`, [id, OWNER, name, shareToken]);
  await q(`INSERT INTO "EventDay" ("id","eventId","label","date","startTime","endTime","location","address","locationType","capacity","createdBy","updatedBy","updatedAt")
    VALUES ($1,$2,'Saturday',$3::date,$3::date + time '18:00',$3::date + time '23:00','FNB Stadium','Soccer City Ave, Nasrec, Johannesburg','VENUE',$4,$5,$5,now())`, [dayId, id, date, capacity, OWNER]);
  let order = 0;
  for (const t of types) {
    await q(`INSERT INTO "Ticket" ("id","eventId","name","price","priceCents","totalQuantity","soldCount","sortOrder","createdBy","updatedBy","updatedAt")
      VALUES ($1,$2,$3,$4::int / 100.0,$4::int,$5,$6,$7,$8,$8,now())`, [`lttype${key}${t.key}`.padEnd(24, '0'), id, t.name, t.price, t.quantity, t.sold ?? 0, order++, OWNER]);
  }
  return { id, dayId };
};

// Paid orders of 1, 2, 3 and 4 tickets in turn (ten tickets every four
// orders), each with everything a real sale leaves: items, payment, tickets,
// and the buyer as a guest with an invite. Every id is predictable, so k6 can
// work out each ticket's QR code, which is signed from its id and never stored.
const sell = async (key, ev, types) => {
  let firstOrder = 0;
  let firstTicket = 0;
  for (const t of types) {
    if (!t.sold) continue;
    if (t.sold % 10) throw new Error('sold must be a multiple of 10');
    const orders = (t.sold / 10) * 4;
    const type = `lttype${key}${t.key}`.padEnd(24, '0');
    const n = `generate_series(${firstOrder + 1}, ${firstOrder + orders}) n`;
    const oid = (p) => `'${p}${key}' || lpad(n::text, ${24 - p.length - key.length}, '0')`;
    const size = '((n - 1) % 4 + 1)';
    const mail = `'buyer' || n || '.${key}@loadtest.invalid'`;
    await q(`INSERT INTO "Guest" ("id","eventId","firstName","surname","email","source","updatedAt") SELECT ${oid('ltg')},'${ev.id}','Buyer',n::text,${mail},'TICKET_PURCHASE',now() FROM ${n}`);
    await q(`INSERT INTO "Invite" ("id","eventId","guestId","token","status","used","usedAt","deliveryMethod","createdBy","updatedBy","updatedAt")
      SELECT ${oid('lti')},'${ev.id}',${oid('ltg')},md5('a${key}' || n) || md5('b${key}' || n),'ACCEPTED',true,now(),'EMAIL','ticket-purchase','ticket-purchase',now() FROM ${n}`);
    for (const table of ['InviteEventDay', 'Attendance']) {
      await q(`INSERT INTO "${table}" ("id","inviteId","eventDayId") SELECT ${oid('ltd')},${oid('lti')},'${ev.dayId}' FROM ${n}`);
    }
    await q(`INSERT INTO "TicketOrder" ("id","eventId","tenantId","status","buyerName","buyerEmail","idempotencyKey","requestFingerprint","subtotalCents","commissionCents","platformFixedFeeCents",
        "processingFeeCents","totalCents","transactionChargeCents","commissionBps","subaccountCode","termsVersion","holdExpiresAt","holdReleasedAt","paidAt","paidReference",
        "confirmationEmailClaimedAt","confirmationEmailSentAt","guestId","sellerName","policyRef","updatedAt")
      SELECT ${oid('lto')},'${ev.id}','ltorgfnb0000000000000000','PAID','Buyer ' || n,${mail},'seed-${key}-' || n,md5('${key}' || n),${size}*${t.price},${size}*${t.price}/50,0,
        ${size}*${t.price}/25,${size}*${t.price}*106/100,${size}*${t.price}*6/100,200,'ACCT_loadtest','${TERMS}',now(),now(),now(),'seed_${key}_' || n,now(),now(),${oid('ltg')},'FNB Load Test','RP-${key}-' || n,now() FROM ${n}`);
    await q(`INSERT INTO "TicketOrderItem" ("id","orderId","ticketTypeId","typeName","quantity","unitPriceCents","admitsAllDays") SELECT ${oid('ltm')},${oid('lto')},'${type}','${t.name}',${size},${t.price},true FROM ${n}`);
    await q(`INSERT INTO "TicketOrderPayment" ("id","orderId","reference","status","updatedAt") SELECT ${oid('ltp')},${oid('lto')},'seed_${key}_' || n,'SUCCEEDED',now() FROM ${n}`);
    await q(`INSERT INTO "IssuedTicket" ("id","orderId","eventId","ticketTypeId","orderItemId","number","indexInOrder")
      SELECT 'ltk${key}' || lpad((${firstTicket} + row_number() OVER (ORDER BY n, i))::text, ${24 - 3 - key.length}, '0'), ${oid('lto')},'${ev.id}','${type}',${oid('ltm')},
        'TK-${key}-' || n || '-' || i, i FROM ${n}, LATERAL generate_series(1, ${size}) i`);
    firstOrder += orders;
    firstTicket += t.sold;
  }
  return firstTicket;
};

const types = (s) => [
  { key: 'gen', name: 'General', price: 45_000, quantity: 80_000, sold: s[0] },
  { key: 'gold', name: 'Golden Circle', price: 120_000, quantity: 10_000, sold: s[1] },
  { key: 'vip', name: 'VIP', price: 250_000, quantity: 5_000, sold: s[2] },
];

// Scenario B leaves 100 General, and 236 places under the stadium's capacity,
// so the type's own stock is what runs out.
const saleTypes = types(sold === '100-left' ? [79_900, 9_700, 4_900] : [0, 0, 0]);
const sale = await event('sale', 'Stadium Night', 'a'.repeat(64), day(60), CAPACITY, saleTypes);
log(`Stadium Night: ${await sell('sale', sale, saleTypes)} tickets sold`);

const doorTypes = types([80_000, 10_000, 5_000]);
const door = await event('door', 'Stadium Night (the door)', 'b'.repeat(64), day(0), CAPACITY, doorTypes);
const doorSold = await sell('door', door, doorTypes);
// As its own sales would have left it: a day with a capacity has a counter
// from its first checkout on (ticket-stock.repository.ts).
await q('INSERT INTO "EventDayTicketCount" ("eventDayId","soldCount") VALUES ($1,$2)', [door.dayId, doorSold]);
log(`the door: ${doorSold} tickets issued`);

const otherTypes = [{ key: 'gen', name: 'General', price: 45_000, quantity: 1_000, sold: 1_000 }];
const other = await event('othr', 'Another Night', 'c'.repeat(64), day(0), null, otherTypes);
log(`another event: ${await sell('othr', other, otherTypes)} tickets issued`);

await q(`INSERT INTO "EventAssignment" ("id","tenantId","userId","eventId","createdBy") SELECT 'lta' || n,'ltorgfnb0000000000000000','ltscanner' || lpad(n::text, 15, '0'),'${door.id}','${OWNER}' FROM generate_series(1,100) n`);
const orphans = await q(`SELECT (SELECT count(*) FROM "IssuedTicket" t LEFT JOIN "TicketOrder" o ON o.id = t."orderId" LEFT JOIN "TicketOrderItem" i ON i.id = t."orderItemId" LEFT JOIN "Ticket" y ON y.id = t."ticketTypeId" WHERE o.id IS NULL OR i.id IS NULL OR y.id IS NULL)
  + (SELECT count(*) FROM "TicketOrder" o LEFT JOIN "Guest" g ON g.id = o."guestId" LEFT JOIN "Invite" i ON i."guestId" = g.id WHERE g.id IS NULL OR i.id IS NULL) AS n`);
if (Number(orphans.rows[0].n)) throw new Error('the seeded rows do not belong together');
await q('VACUUM ANALYZE');
await q('CHECKPOINT');
const { rows } = await q(`SELECT (SELECT count(*) FROM "IssuedTicket")::int tickets, (SELECT count(*) FROM "TicketOrder")::int orders, pg_size_pretty(pg_database_size('evelope')) size`);
log(JSON.stringify(rows[0]));
await c.end();
