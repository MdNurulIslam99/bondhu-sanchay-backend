// Moves costs out of profit records into their own collection, and gives the new "costs" page to everyone
// who already had "profits". Safe to run repeatedly: a second run finds nothing left to move.
//   npm run db:split-costs
import mongoose from 'mongoose';
import { connectDB } from '../src/config/db.js';
import { audit } from '../src/lib/tx.js';
import { Cost, RoleAction, UserPermission } from '../src/models/index.js';

try {
  await connectDB();
  const profits = mongoose.connection.db.collection('profits');
  const old = await profits.find({ cost: { $exists: true } }).toArray();
  const moved = [];
  for (const row of old) {
    if (row.cost > 0) {
      // A leftover note on a record with a cost described that cost ("Cashout cost"), so it moves with it.
      const note = row.note && !/from a verified payment|^personal investment/i.test(row.note) ? row.note : '';
      moved.push(await Cost.create({ accountId: row.accountId, month: row.month, amount: row.cost, note }));
      if (note) await profits.updateOne({ _id: row._id }, { $set: { note: '' } });
    }
    await profits.updateOne({ _id: row._id }, { $unset: { cost: '' } });
  }
  // The page and its actions follow "profits".
  const pages = await UserPermission.updateMany({ pages: 'profits', $nor: [{ pages: 'costs' }] }, { $push: { pages: 'costs' } });
  let roles = 0;
  for (const row of await RoleAction.find()) {
    if (row.modules?.profits && !row.modules.costs) { row.modules = { ...row.modules, costs: row.modules.profits }; row.markModified('modules'); await row.save(); roles++; }
  }
  if (moved.length || pages.modifiedCount || roles) await audit({ name: 'split costs' }, 'Moved costs out of profit records', 'import', undefined, { after: { costs: moved.length, userPermissions: pages.modifiedCount, roles } });
  console.log(`Costs moved: ${moved.length}. Profit records cleaned: ${old.length}. User permissions updated: ${pages.modifiedCount}. Roles updated: ${roles}.`);
} catch (error) {
  console.error('Split failed:', error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
