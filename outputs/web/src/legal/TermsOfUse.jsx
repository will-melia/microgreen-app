import { APP_NAME, GRACE_DAYS, HISTORY_ORDERS_FREE, PAID_AI_PENCE_PER_MONTH, PRICE_GBP_MONTH, TRIAL } from '../../shared/app.js'
import { COMPANY } from '../../shared/company.js'
import { DpaLink, Email, PrivacyLink, Section, Who, pounds } from './parts.jsx'

export default function TermsOfUse() {
  return (
    <>
      <p>These are the rules for using {APP_NAME}. They are a contract between you and us. “We” means the business below. “You” means the business that has the account.</p>
      <Who />

      <Section title="1. For businesses only">
        <p>{APP_NAME} is a tool for growing businesses, including sole traders. By using it you confirm that you use it for your business, not mainly for personal use. You must be 18 or over, and able to agree to this contract for your business.</p>
        <p>The <DpaLink /> is part of this contract. The <PrivacyLink /> explains how we use personal information.</p>
      </Section>

      <Section title="2. Your account">
        <ul>
          <li>Give true details and keep them up to date.</li>
          <li>One account is for one farm.</li>
          <li>Keep your password and sign-in details safe. You are responsible for what is done with your account.</li>
          <li>Tell us quickly if you think someone else has got in.</li>
        </ul>
      </Section>

      <Section title="3. Free trial">
        <p>The trial is free. You do not need a card. It has no time limit. It is limited by how much you use it:</p>
        <ul>
          <li>{TRIAL.trays} trays logged as sown</li>
          <li>{TRIAL.orders} live orders delivered or invoiced</li>
          <li>{pounds(TRIAL.aiPencePerWeek)} of AI use each week</li>
        </ul>
        <p>Orders and sowings you upload from a spreadsheet, dated up to the day you signed up, do not count, nor do up to {HISTORY_ORDERS_FREE} older orders you type in, so you can bring your old records in. When you reach a limit, you need to subscribe to go past it. Reaching a limit does not delete your records.</p>
        <p>Trays count when you log them. You can correct or undo a mistake within 24 hours; after that, deleting or changing a sowing does not give trays back. Trays already growing when you join do not count if you enter them in your first week, dated before the day you signed up.</p>
      </Section>

      <Section title="4. Paid plan and payments">
        <ul>
          <li>The paid plan costs £{PRICE_GBP_MONTH} a month. {COMPANY.vatNumber ? 'The price includes VAT.' : 'We are not registered for VAT, so no VAT is added.'}</li>
          <li>It has no limit on trays or orders. It includes {pounds(PAID_AI_PENCE_PER_MONTH)} of AI use each month.</li>
          <li>Stripe takes the payment. We do not store your card details.</li>
          <li>It renews each month, and your card is charged, until you cancel.</li>
          <li>If a renewal payment fails, you keep access for {GRACE_DAYS} days while you put it right.</li>
          <li>If we change the price, we will email you at least 30 days before. You can cancel before the new price starts.</li>
        </ul>
      </Section>

      <Section title="5. Cancelling">
        <p>You can cancel at any time, from the plan and payments screen in the app or by emailing <Email />. You keep access until the end of the time you have paid for. We do not give refunds for part of a month, unless the law says we must or these terms say so.</p>
        <p>After your paid time ends, you can still sign in, manage payments and download your data. The rest of the app stops until you subscribe again.</p>
      </Section>

      <Section title="6. AI features and your AI allowance">
        <p>Some features use AI, such as the assistant and order predictions. AI use costs us money, so each account has an allowance: {pounds(TRIAL.aiPencePerWeek)} a week on the trial and {pounds(PAID_AI_PENCE_PER_MONTH)} a month on the paid plan. When it is used up, AI features pause until it starts again: the weekly one on Monday, the monthly one on the 1st. The rest of the app carries on. The allowance is not money. It cannot be refunded or moved, and unused allowance does not carry over.</p>
        <p>The assistant can change your records when you ask it to. It can get things wrong or misunderstand you. Check any important change.</p>
      </Section>

      <Section title="7. Check what the app tells you">
        <p>{APP_NAME} helps you plan and keep records. It does not replace your own judgement. You must check:</p>
        <ul>
          <li><b>Predictions</b> of orders, sowing and harvests. They are estimates and can be wrong.</li>
          <li><b>Assistant answers.</b> They can sound sure and still be wrong.</li>
          <li><b>Allergen information.</b> You are responsible for food safety, labels, allergen information and traceability. Check it against your seed suppliers and your own process.</li>
          <li><b>Money and tax figures</b>, invoices and VAT details. We do not give tax, accounting, legal or food safety advice.</li>
        </ul>
        <p>Your customers pay you directly, for example by bank transfer. {APP_NAME} only keeps the record. We do not collect, hold or move that money, and we are not part of your sales.</p>
      </Section>

      <Section title="8. Your data">
        <p>The records you put in are yours. We use them to run the service for you, as the <DpaLink /> explains. You need the right to put them in, including details about your customers and staff.</p>
        <p>You can download your farm records as a zip of CSV files, and the assistant’s saved notes from the Memory page. Keep your own copy of anything you must keep by law.</p>
      </Section>

      <Section title="9. Fair use">
        <p>You must not:</p>
        <ul>
          <li>break the law with the service, or put in anything unlawful;</li>
          <li>try to get at another account or another farm’s data;</li>
          <li>attack, overload, probe or get round the security or limits of the service;</li>
          <li>make several accounts to get more free use;</li>
          <li>sell or hire out the service to others, or copy it to build a competing one;</li>
          <li>use the assistant for things that have nothing to do with your business.</li>
        </ul>
      </Section>

      <Section title="10. Availability and changes">
        <p>We work to keep {APP_NAME} running, but we do not promise it will always be available or free of faults. It may be down for repairs, or because a supplier is down. We may add, change or remove features. If we remove something important that you pay for, we will tell you first where we can, and you can cancel.</p>
      </Section>

      <Section title="11. Pausing or ending your account">
        <ul>
          <li>We may pause or end your access if you seriously break these terms, do not pay, or put the service or other people at risk. We will tell you why, unless the law or safety stops us.</li>
          <li>We may close the whole service with at least 30 days’ notice by email. We will refund any time you have paid for and will not get.</li>
          <li>You can ask us to delete your account at any time. Cancel your subscription and download your data first. Deleting an account cannot be undone.</li>
        </ul>
      </Section>

      <Section title="12. Our responsibility to you">
        <p>Nothing in these terms limits our responsibility for death or personal injury caused by our negligence, for fraud, or for anything else the law does not allow us to limit.</p>
        <p>Apart from that:</p>
        <ul>
          <li>we provide the service with reasonable care and skill, and make no other promises about it;</li>
          <li>we are not responsible for lost profit, lost sales, lost crops or stock, lost goodwill, or other indirect loss;</li>
          <li>our total responsibility to you, for everything in any 12 months, is limited to what you paid us in the 12 months before the problem, or £100 if that is more.</li>
        </ul>
      </Section>

      <Section title="13. Changes to these terms">
        <p>We may update these terms. For an important change, we will tell you at least 30 days before where we can, and the app will ask you to accept the new version. If you do not agree, you can cancel and ask us for a copy of your data.</p>
      </Section>

      <Section title="14. Questions and complaints">
        <p>Email <Email />. We will reply as soon as we can. For complaints about personal information, see the <PrivacyLink />.</p>
      </Section>

      <Section title="15. General points">
        <p>If part of these terms cannot be enforced, the rest still applies. If we do not use a right straight away, we do not lose it. You cannot pass this contract to someone else without our agreement. We may pass it to a business that takes over the service, and we will tell you. Nobody else has rights under it.</p>
        <p>The law of England and Wales applies, and its courts decide any dispute.</p>
      </Section>
    </>
  )
}
