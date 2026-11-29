// Contact messages: questions sent from the website's Contact Us page. The admin panel lists them as
// Lead Members. Applying to join is a separate thing: see leads.js (Member Requests).
import { z } from 'zod';
import { today } from '../domain/calculations.js';
import { conflict, notFound } from '../lib/errors.js';
import { contains, send, sendList } from '../lib/respond.js';
import { listQuery, optionalText, phone, text } from '../lib/schemas.js';
import { limiter } from '../lib/security.js';
import { actorOf, audit, transaction, view } from '../lib/tx.js';
import { Message } from '../models/index.js';

const STATUS = z.enum(['new', 'read']);

export default function messageRoutes(api) {
  const tag = 'Contact messages';
  api.post('/public/messages', {
    tag, summary: 'Send a question from the Contact Us page', limit: limiter(5),
    // `website` is a honeypot: real visitors never see or fill it.
    body: z.strictObject({ name: text(80).min(2), phone, email: z.union([z.literal(''), z.email()]).optional(), subject: optionalText(120).optional(),
      message: text(5000).min(5), website: z.string().max(200).optional(), captchaToken: z.string().max(4000).optional() }),
  }, async (req, res) => {
    const { website, captchaToken, ...input } = req.input.body;
    if (!website) await Message.create({ ...input, date: today() });
    send(res, null, { status: 202, message: 'Your message has been received.' });
  });

  const query = listQuery({ sort: ['createdAt', 'date', 'name', 'status'], filters: { status: STATUS.optional() } });
  // Whoever may see, edit or delete members may do the same with these.
  api.get('/messages', { tag, summary: 'List contact messages (Lead Members)', access: ['members', 'view'], query }, async (req, res) => {
    const { status, search } = req.input.query;
    const filter = { ...(status ? { status } : {}), ...(search ? { $or: ['name', 'phone', 'email', 'subject', 'message'].map(key => ({ [key]: contains(search) })) } : {}) };
    await sendList(res, { model: Message, filter, query: req.input.query, map: rows => rows.map(row => view(row)), name: 'messages', columns: ['id', 'name', 'phone', 'email', 'subject', 'message', 'date', 'status'] });
  });
  const change = remove => async (req, res) => {
    const data = await transaction(async session => {
      const row = await Message.findById(req.input.params.id).session(session);
      if (!row) throw notFound();
      const before = { status: row.status };
      if (remove) await row.deleteOne({ session });
      else {
        const next = req.input.body.status;
        if (row.status === next) throw conflict('Message is already marked this way', 'INVALID_TRANSITION');
        row.status = next;
        await row.save({ session });
      }
      // The audit log keeps no message text or phone number.
      await audit(actorOf(req), remove ? 'Deleted' : 'Updated', 'messages', row._id, { before, session });
      return remove ? null : view(row);
    });
    send(res, data);
  };
  api.patch('/messages/:id', { tag, summary: 'Mark read or unread', access: ['members', 'update'], body: z.strictObject({ status: STATUS }) }, change(false));
  api.delete('/messages/:id', { tag, summary: 'Delete a message', access: ['members', 'delete'] }, change(true));
}
