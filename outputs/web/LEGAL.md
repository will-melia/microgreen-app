---
schema: 2
name: traywise-legal
description: Traywise legal pages and terms acceptance - placeholders to fill, owner to-dos, code gaps, solicitor checks and sources
tags: [traywise, legal, gdpr, terms, privacy, dpa]
scope: project
type: reference
collection: active
authority: supporting
status: active
created: 2026-12-13
updated: 2026-12-13
last_confirmed: 2026-12-13
source: UK guidance searched 2026-12-13 (listed below) and the code in this folder
---

# Traywise: the legal pages

These are drafts written from the code and from public guidance. A solicitor has not checked them. Get them checked before anyone outside uses the app.

## What was written

| Where | What |
|---|---|
| `/legal/terms` (`src/legal/TermsOfUse.jsx`) | Business-only terms: trial limits, £ price, AI allowance, renewal, cancelling, what the grower must check, liability |
| `/legal/privacy` (`src/legal/Privacy.jsx`) | Privacy notice, including the AI features, suppliers, retention, rights and complaints |
| `/legal/data-processing` (`src/legal/DataProcessing.jsx`) | Article 28 processor terms between each farm and you |
| `/legal/cookies` (`src/legal/Cookies.jsx`) | Two cookies and one item of session storage. No banner, as nothing is optional |
| `src/Legal.jsx` | The pages, and `TermsGate`, the accept screen |
| `server/legal.js`, `server/db/31_legal.sql` | Records who accepted which version. Owner and admin accounts are never asked |
| `shared/legal.js` | `LEGAL_VERSION`. Change it to make every farm accept again |
| `server/test/legal.test.js` | Tests for the acceptance route and table |

Product name, price and limits come from `shared/app.js`. The cookie lifetimes, lockout behaviour and the 7, 30 and 90 day periods in the wording are typed in, so update the pages if the code changes.

## Fill these in

In `shared/company.js`:

- `legalName`. A sole trader trading as Traywise needs their own name too, for example "Jane Smith, trading as Traywise".
- `address`: a real address where documents can be served.
- `email`: used for support, rights requests and complaints. Someone must read it.
- `companyNumber`: limited companies only.
- `vatNumber`: only if VAT registered. The terms then say the price **includes** VAT, so the Stripe price must be tax-inclusive.

At the top of `src/legal/parts.jsx`:

- `HOSTING.provider`, `HOSTING.country`, `HOSTING.backups` (for example "30 days"). Hosting is not chosen yet.
- `REGISTERED_IN`: only shown when `companyNumber` is set.

## Your to-dos

**Suppliers**

1. Choose a host. Sign or accept its data processing agreement. Check where it stores data, that the database and backups are encrypted, and how long backups last.
2. Stripe, Resend and OpenRouter publish data processing agreements that apply when you accept their terms. Save a copy of each, with the date. Check that each covers UK transfers. Check Stripe and Resend on the Data Privacy Framework list, including the UK extension.
3. OpenRouter: keep prompt and chat logging **off**, turn on zero data retention for the whole account, and do not add plugins or web search (they fall outside zero retention).
4. Decide which AI model providers and countries you accept. The code asks for zero retention and no data collection, but does **not** limit the country. The default models are from DeepSeek; the chat moves to an OpenAI model (GPT-6.1 Terra) when the 13 December change in the live folder is merged in. Limit providers (`provider.only` or `ignore`), then confirm the transfer safeguards for the ones left. Record that assessment (the "data protection test", often still called a transfer risk assessment).
5. Google sign-in, if used: put the privacy and terms addresses on the Google consent screen.

**Data protection running jobs**

6. Complaints: give each a date received, acknowledge within 30 days (counted from the day after receipt), look into it without undue delay, keep the person updated and send the outcome. Keep a log. This duty has applied since 19 June 2026.
7. Rights requests: check who is asking, answer within one month. A request from a farm's customer or staff member goes to the farm.
8. Breach plan: who decides, how to reach affected farms, and a breach log. As controller, report to the regulator within 72 hours where the law requires it. As processor, tell farms without undue delay.
9. Keep a short record of processing, a note of why legitimate interests applies, and a check on whether the AI processing needs a full impact assessment.
10. Run `npm run auth:purge` every day on the live server. **Nothing runs it now**, and the privacy notice says you aim to delete security records after 90 days.
11. Decide how long to keep lapsed accounts. Today they are kept until someone asks. The notice says so, but a time limit is better practice.

**Promises the terms make that you keep by hand**

12. Email farms at least 30 days before a price rise, an important change to the terms, a new host or AI service, or closing the service. Bump `LEGAL_VERSION` when they must accept again.
13. Refund unused paid time if you close the service, or a farm cancels over a new supplier.
14. In the Stripe customer portal, let farms cancel at the end of the paid period and update their card.
15. Think about professional indemnity and cyber insurance, and set the liability limit with that in mind.

## What the code does not do yet

The pages describe what it does today. Fixing these would let them say something better.

1. **No way to carry out "ask us to delete my account" safely.** There is `DELETE /api/auth/me` but no button, and no admin or command-line delete. Add one that cancels the Stripe subscription first.
2. **`DELETE /api/auth/me` does not cancel the Stripe subscription** (checked 13 December 2026; `cancelSubscriptionFor` exists in `server/stripe.js` but was not yet called). A deleted account could go on being charged.
3. Expired sign-in records (with IP address and browser), unconfirmed sign-ups (name, email, phone, password hash), used reset links and old invitations are never deleted.
4. The assistant chat stays in the browser tab after sign-out. Clearing `agent-chat-*` on sign-out is a small change in `src/Gate.jsx`.
5. The data download covers farm records. It does not include account details (name, email, phone, "about me") or the logo. Send those by hand for an access request.
6. A customer with orders cannot be deleted or anonymised in one step. Their name can remain in assistant memory history, saved forecasts and the assistant's action record until the account is deleted.
7. Saved forecast runs, with the evidence sent to the model, build up for as long as the account exists.
8. Acceptance is enforced by the screen and at checkout, not on every API route. `hasAccepted(userId)` is exported if you want more.
9. A farm that will not accept a new version cannot reach the download button. The terms tell them to ask for a copy.
10. Set `TRUST_PROXY` on the live server, or security records hold the proxy's address.

## For the solicitor

1. The liability section: exclusions, the cap (12 months' fees or £100 if more), and whether they pass the reasonableness test in the Unfair Contract Terms Act 1977. Should data protection claims have a separate cap, or none?
2. Business-only use. The subscription contract rules that start on 1 January 2027 cover consumers, not business-to-business contracts. A sole trader buying for their farm is not a consumer. A hobby grower might be. Should sign-up ask them to confirm business use more clearly?
3. Governing law is written as England and Wales. Change it if the business is elsewhere in the UK.
4. Accepting the DPA by tick box; the audit conditions; general permission for AI model providers picked automatically.
5. Transfers, especially onward to AI model providers.
6. Whether the chat's session storage is "strictly necessary" under PECR, or needs the newer appearance and functionality exception with a way to opt out.
7. Lawful bases and retention periods.
8. Refunds, price changes, suspension and notice periods.
9. Acceptance records are deleted with the account. Should a minimal record be kept to defend claims?

## Sources

Checked by web search or page fetch on 13 December 2026. Law firm pages are commentary, so the solicitor should check the primary text.

**Data protection**

- The regulator became the Information Commission on 30 September 2026: [GOV.UK](https://www.gov.uk/government/news/information-commission-succeeds-the-ico-as-uks-data-protection-regulator)
- Privacy notice contents: [ICO](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/the-right-to-be-informed/what-privacy-information-should-we-provide/) (the page says it is under review after the Data (Use and Access) Act 2025)
- Complaints procedure: [ICO guidance](https://ico.org.uk/for-organisations/how-to-deal-with-data-protection-complaints/), [ICO news](https://ico.org.uk/about-the-ico/media-centre/news-and-blogs/2026/06/new-data-protection-complaints-law-now-in-force/), [CMS](https://cms.law/en/gbr/legal-updates/data-use-and-access-act-2025-new-statutory-rules-on-handling-data-protection-complaints-from-19th-june-2026)
- Processor contracts (Article 28): [ICO](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/accountability-and-governance/contracts-and-liabilities-between-controllers-and-processors-multi/what-needs-to-be-included-in-the-contract/)
- International transfers (guidance updated 15 January 2026, new test from 5 February 2026): [Kennedys](https://www.kennedyslaw.com/en/thought-leadership/article/2026/the-ico-s-2026-updated-international-transfer-guidance-decoding-the-new-uk-regime/), [Burges Salmon](https://www.burges-salmon.com/articles/102mh1d/the-data-use-and-access-act-2025-key-implications-for-businesses-as-the-new-in/)
- Cookies and browser storage: [ICO exceptions](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/)

**Contracts and websites**

- Subscription rules do not apply to business-to-business contracts: [government guidance](https://assets.publishing.service.gov.uk/media/6acf97da2de3184ccf8b814e/subscription-contracts-rules-guidance.pdf), [2026 regulations](https://www.legislation.gov.uk/ukdsi/2026/9780348287912)
- Consumer definition and sole traders: [Consumer Rights Act 2015, section 2 notes](https://www.legislation.gov.uk/ukpga/2015/15/section/2/notes)
- Liability limits between businesses: [CMS](https://cms.law/en/int/expert-guides/limitations-and-exclusions-of-liability-in-b2b-contracts/england-and-wales)
- What a service website must show: [E-Commerce Regulations 2002, regulation 6](https://www.legislation.gov.uk/uksi/2002/2013/regulation/6), [company trading disclosures](https://www.legislation.gov.uk/uksi/2015/17/part/6)

**Suppliers**

- [OpenRouter data processing agreement](https://openrouter.ai/data-processing-agreement), [provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)
- [Resend data processing addendum](https://resend.com/legal/dpa)
- [Stripe data transfers addendum](https://stripe.com/gb/legal/dta)

Not confirmed from a source in this search: that liability for fraud cannot be excluded, and the 72-hour breach deadline. Both are long-standing rules, but check them.
