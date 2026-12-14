import { APP_NAME } from '../../shared/app.js'
import { COMPANY } from '../../shared/company.js'
import { Email, HOSTING, PrivacyLink, Section, Terms, TermsLink, Who } from './parts.jsx'

export default function DataProcessing() {
  return (
    <>
      <p>This agreement covers personal information in your farm records in {APP_NAME}. It is the contract that Article 28 of the UK GDPR asks for. It is part of our <TermsLink />. If the two disagree about personal information, this agreement wins.</p>
      <p><b>You</b> (the farm) are the controller. <b>We</b> ({COMPANY.legalName}) are the processor. Information about your own account is covered by our <PrivacyLink /> instead.</p>
      <Who />

      <Section title="1. What we process">
        <Terms rows={[
          ['Subject and purpose', `Providing ${APP_NAME}: planning, growing, order, customer, invoice and money records, and the AI features you use.`],
          ['What we do with it', 'Store, show, organise, calculate, back up where our host does so, export, send to AI providers for AI features, and delete.'],
          ['How long', 'For as long as you have an account, then until deleted as set out below.'],
          ['Types of information', 'Names, business names, email addresses, phone numbers, addresses, delivery notes (which might include access details), orders, payments and amounts owed, staff names and jobs, and anything else you type into notes or tell the assistant.'],
          ['Whose information', 'Your customers and their contacts, possible customers, your staff, family and helpers, and other people you mention.'],
        ]} />
        <p>Do not put in special category information, such as health, religion or ethnic origin, or information about criminal offences. The service is not built for it.</p>
      </Section>

      <Section title="2. Your instructions">
        <p>We only process this information on your documented instructions. These are this agreement, the <TermsLink />, what you do in the app, and written requests to us. That includes transfers outside the UK as described below. If UK law requires us to do something else, we will tell you first unless the law forbids it. We will tell you if we think an instruction breaks data protection law.</p>
      </Section>

      <Section title="3. Your duties">
        <p>You must have a lawful reason to put the information in, tell the people concerned what you do with it, and keep it accurate and no more than you need.</p>
      </Section>

      <Section title="4. Confidentiality">
        <p>Anyone we allow to handle this information must be bound to keep it confidential.</p>
      </Section>

      <Section title="5. Security">
        <p>We take the technical and organisational steps that Article 32 of the UK GDPR requires, suited to the risk. They include:</p>
        <ul>
          <li>encrypted (HTTPS) connections to the live service;</li>
          <li>database rules that keep each farm’s records apart from every other farm’s;</li>
          <li>passwords stored only as strong one-way hashes;</li>
          <li>short-lived sign-in tokens, with longer-lived ones stored only as hashes and replaced on each use;</li>
          <li>a temporary lock after repeated wrong passwords, and limits on repeated requests;</li>
          <li>a security log of sign-ins and account changes.</li>
        </ul>
        <p>We may change these, but not so as to weaken protection overall.</p>
      </Section>

      <Section title="6. Other processors">
        <p>You give us general permission to use these sub-processors:</p>
        <Terms rows={[
          [HOSTING.provider, `Hosting and the database, in ${HOSTING.country}.`],
          ['Cloudflare', 'Passes requests to the app through the farm website. Its servers are in many countries.'],
          ['OpenRouter', 'Passes AI requests to model providers. United States.'],
          ['AI model providers chosen through OpenRouter', 'Run the AI model. Only providers that do not keep the data or train on it may be chosen. Locations vary. OpenRouter publishes its providers at openrouter.ai/providers.'],
        ]} />
        <p>We will email you at least 30 days before adding or replacing our host or AI service. You can object. If we cannot agree, you can cancel and we will refund any time you have paid for and not used. The model provider used for a request is picked automatically under the rule above, so we do not give notice of each one.</p>
        <p>We put each sub-processor under written terms with data protection duties that give the same level of protection as this agreement, and we remain responsible to you for what they do.</p>
        <p>You can avoid AI processing by not opening the assistant and leaving order predictions off.</p>
        <p>Stripe (payments) and Resend (account emails) handle your account information, not your farm records.</p>
      </Section>

      <Section title="7. Outside the UK">
        <p>We only send this information outside the UK with safeguards that UK law accepts: UK adequacy rules, or the UK regulator’s International Data Transfer Agreement or Addendum.</p>
      </Section>

      <Section title="8. Helping you">
        <ul>
          <li><b>People’s requests.</b> The app lets you view, correct and export records. A customer with orders cannot be deleted, because that would remove your sales records, but you can edit their details. Saved notes, predictions and change history may still mention someone. Ask us and we will help remove it. If someone sends their request to us, we will pass it to you.</li>
          <li><b>Your other duties.</b> Taking into account what we do and what we know, we will help you with security, breach reports, impact assessments and talking to the regulator.</li>
        </ul>
      </Section>

      <Section title="9. Data breaches">
        <p>If there is a personal data breach affecting your information, we will tell you without undue delay after we find out. We will say what happened, what is affected and what we are doing, and add more as we learn it, so you can meet your own deadlines.</p>
      </Section>

      <Section title="10. When it ends">
        <p>You choose: get your information back, or have it deleted, or both. Download your farm records as a zip of CSV files, and the assistant’s saved notes from the Memory page, then delete your account or ask us at <Email />. If you only stop paying, we keep your records so you can come back, until you ask us to delete them. When deleted, they are removed from the live database, and any copies in backups go within {HOSTING.backups}. We keep only what UK law requires us to keep.</p>
      </Section>

      <Section title="11. Checks and audits">
        <p>We will give you the information you need to show that we meet these duties. We will allow and help with audits, including inspections, by you or an auditor you appoint. Please give reasonable notice, keep what you learn confidential, avoid disturbing other farms’ data or our service, and cover your own costs.</p>
      </Section>
    </>
  )
}
