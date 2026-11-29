// One-off: brings the website wording up to date after Member Request and Contact us became two pages.
// It uses the admin API, so every change is checked and written to the audit log. It reads no .env file.
//
//   node scripts/update-website-content.js                                  (the live API)
//   node scripts/update-website-content.js http://localhost:5001/api/v1
//
// It asks for an admin login, lists the changes and saves them only after "yes". Wording that someone
// has already edited is left as it is, so running it twice changes nothing.
import { createPrompt } from './prompt.js';

const API = (process.argv[2] || 'https://bondhu-sanchay-backend.vercel.app/api/v1').replace(/\/+$/, '');

const FAQ = {
  question: 'How can I become a member?',
  outdated: /\bdemo\b|contact page/i,
  answer: 'Send a Member Request from the Member Request page. Once an admin approves it, sign up on the website with the same email and mobile number.',
};
const PRIVACY = {
  after: 'Account details you enter when signing up',
  item: '<li>Member Request details: your name, mobile number and email address, plus your address and message if you add them.</li>',
};
// Each row: section, position, wording, and the earlier wording it may replace.
const row = (section, position, now, before) => ({ sectionHeader: `Section ${section}`, position, now, before });
const PAGES = {
  'member-request': [
    row(1, 1, { title: 'Become a member.', subTitle: 'An invitation to begin', description: '<p>Send a Member Request to join. Once an admin approves it, you can sign up on the website.</p>' },
      { title: 'Come, let us start together.', description: '<p>Interested in joining, or want to know more? We would love to hear from you.</p>' }),
    row(2, 1, { title: 'Your savings, our shared strength.', subTitle: '', description: '<p>Just ৳500 a month. Regular saving builds a good habit.</p>' }),
    row(3, 1, { title: 'Send your Member Request', subTitle: 'Step 1', description: '' }, { title: 'Tell us you are interested' }),
    row(3, 2, { title: 'Wait for the admin to approve it', subTitle: 'Step 2', description: '' }, { title: 'Learn the membership rules' }),
    row(3, 3, { title: 'Sign up with the same email and mobile number', subTitle: 'Step 3', description: '' }, { title: 'Join the journey together' }),
  ],
  'contact-us': [
    row(1, 1, { title: 'Contact us.', subTitle: 'We are here to help', description: '<p>Want to know something, or have a question? Send us a message.</p>' }),
    row(2, 1, { title: 'Have a question, ask us.', subTitle: '', description: '<p>Ask about the circle, monthly savings, investment projects or your privacy.</p>' }),
  ],
};

let token;
async function call(method, path, body) {
  const response = await fetch(API + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const fields = Object.entries(json?.errors || {}).map(([key, text]) => `${key}: ${text}`).join(', ');
    throw new Error(`${method} ${path}: ${json?.message || response.status}${fields ? ` (${fields})` : ''}`);
  }
  return json.data;
}
const all = (path, query = '') => call('GET', `${path}?limit=500${query}`);

async function plan() {
  const changes = [], notes = [];
  const change = (label, run) => changes.push({ label, run });

  const faq = (await all('/faqs')).find(item => item.question === FAQ.question);
  if (faq && FAQ.outdated.test(faq.answer)) change(`FAQ "${FAQ.question}": new answer`, () => call('PATCH', `/faqs/${faq.id}`, { answer: FAQ.answer }));
  else notes.push(faq ? 'FAQ about joining: already edited, left as it is.' : 'FAQ about joining: not found.');

  const pages = await all('/page-names');
  const bySlug = slug => pages.find(page => page.slug === slug);
  const sectionsOf = page => all('/page-sections', `&pageId=${page.id}`);

  const privacy = bySlug('privacy-policy');
  const section = privacy && (await sectionsOf(privacy)).find(item => item.description.includes(PRIVACY.after));
  if (!section) notes.push('Privacy Policy: the "information we collect" list was not found. Add the address there by hand.');
  else if (/member request/i.test(section.description)) notes.push('Privacy Policy: already mentions Member Request, left as it is.');
  else {
    const end = section.description.indexOf('</li>', section.description.indexOf(PRIVACY.after)) + '</li>'.length;
    const description = section.description.slice(0, end) + PRIVACY.item + section.description.slice(end);
    change('Privacy Policy: add the Member Request details (including address) to the information collected', () => call('PATCH', `/page-sections/${section.id}`, { description }));
  }

  // The old "Contact Us" page was about joining, so it becomes the Member Request page. Nothing is deleted.
  const ids = {};
  let request = bySlug('member-request');
  const old = bySlug('contact');
  if (!request && old) {
    request = old;
    change('Page "Contact Us" (about joining): rename to "Member Request"', () => call('PATCH', `/page-names/${old.id}`, { name: 'Member Request', slug: 'member-request' }));
  }
  // Page names are unique, so an old "Contact Us" page that was not renamed above makes room for the new one.
  else if (old && !bySlug('contact-us') && old.name.toLowerCase() === 'contact us') {
    change('Page "Contact Us" (old, no longer shown): rename to "Contact Us (old)"', () => call('PATCH', `/page-names/${old.id}`, { name: 'Contact Us (old)' }));
  }
  for (const [slug, name] of [['member-request', 'Member Request'], ['contact-us', 'Contact Us']]) {
    const page = slug === 'member-request' ? request : bySlug(slug);
    if (page) ids[slug] = page.id;
    else change(`Create page "${name}"`, async () => {
      const made = await call('POST', '/page-names', { name, slug, status: 'active' });
      ids[slug] = made.id;
    });
    const current = page ? await sectionsOf(page) : [];
    for (const wanted of PAGES[slug]) {
      const { sectionHeader, position, now, before = {} } = wanted;
      const label = `${name}, ${sectionHeader} #${position}`;
      const found = current.find(item => item.sectionHeader === sectionHeader && item.position === position);
      if (!found) {
        change(`${label}: add "${now.title}"`, () => call('POST', '/page-sections', { pageId: ids[slug], sectionHeader, position, ...now, images: [], status: 'active' }));
        continue;
      }
      // Only the earlier wording is replaced.
      if (!before.title || found.title !== before.title) continue;
      const patch = { title: now.title };
      if (before.description && found.description === before.description) patch.description = now.description;
      change(`${label}: "${found.title}" becomes "${now.title}"`, () => call('PATCH', `/page-sections/${found.id}`, patch));
    }
  }
  return { changes, notes };
}

const prompt = createPrompt();
try {
  console.log(`API: ${API}`);
  const identifier = await prompt.ask('Admin email: ');
  const password = await prompt.ask('Password (hidden): ', true);
  const session = await call('POST', '/auth/login', { identifier, password });
  token = session.accessToken;
  const { changes, notes } = await plan();
  for (const note of notes) console.log(`- ${note}`);
  if (!changes.length) console.log('Nothing to change.');
  else {
    console.log('\nChanges:');
    changes.forEach((item, index) => console.log(`${index + 1}. ${item.label}`));
    if ((await prompt.ask(`\nSave these ${changes.length} changes? (yes/no) `)) !== 'yes') console.log('Nothing was changed.');
    else {
      for (const item of changes) {
        await item.run();
        console.log(`Saved: ${item.label}`);
      }
      console.log('Done.');
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (token) await call('POST', '/auth/logout').catch(() => {});
  prompt.close();
}
