import { APP_NAME } from '../../shared/app.js'
import { CookiesLink, DpaLink, Email, HOSTING, Section, Terms, Who } from './parts.jsx'

export default function Privacy() {
  return (
    <>
      <p>This notice explains what personal information {APP_NAME} uses, why, and what you can do about it.</p>
      <Who />

      <Section title="Two kinds of information">
        <Terms rows={[
          ['Your account', 'Your sign-in, your payments, security records and your messages to us. We decide how this is used. In data protection law we are the “controller”.'],
          ['Your farm records', 'What you type in about your farm, customers, staff, crops, orders and money. You decide how this is used. You are the controller and we process it for you, under our data processing agreement.'],
        ]} />
        <p><DpaLink /></p>
      </Section>

      <Section title="Customers and staff of a farm">
        <p>If you buy from a farm that uses {APP_NAME}, or work for one, that farm is in charge of your information. Please ask the farm first. If you write to us, we will pass your request to them.</p>
      </Section>

      <Section title="What we collect">
        <Terms rows={[
          ['Account details', 'Name, email address, and mobile number if you give one. Job title and “about me” notes if you add them. Your password is stored only as a scrambled “hash” that we cannot read back.'],
          ['Google sign-in', 'If you use it, Google tells us your name, email address and a Google account number. We never see your Google password.'],
          ['Sign-ups and invitations', 'The details on a sign-up form while you confirm your email, and the email address of anyone invited.'],
          ['Security records', 'Sign-ins, failed sign-ins, password and account changes, with the internet (IP) address and browser used.'],
          ['Payments', 'Your plan, payment status, dates and the reference numbers Stripe gives us. Stripe collects your card details. We do not store them.'],
          ['Use of the service', 'Counts towards your limits: trays, orders and what each piece of AI work cost. The date you accepted our terms.'],
          ['Messages', 'What you send us when you ask for help or complain.'],
          ['Farm records', 'Farm name, address and contacts, logo, invoice and bank payment details, staff names and jobs, customer names, contacts, addresses, delivery notes, orders and payments, growing and cost records, and the assistant’s saved notes.'],
        ]} />
        <p>We get this from you, from Google if you use Google sign-in, from Stripe about payments, and from the person who invited you. We need your name, email and a way to sign in to give you an account. Your mobile number is optional.</p>
      </Section>

      <Section title="Why we use it, and our legal reason">
        <Terms rows={[
          ['To give you the service and your account', 'Our contract with you. Where the account is in a company’s name, our legitimate interest in providing the service to that company.'],
          ['To send account emails, such as confirming your address or resetting a password', 'Our contract with you.'],
          ['To take payments and keep business records', 'Our contract with you, and our legal duties on tax and accounts.'],
          ['To keep the service safe, stop abuse and fix faults', 'Our legitimate interest in running a secure and working service.'],
          ['To record that you accepted our terms, and to deal with disputes', 'Our legitimate interest in being able to show what was agreed and to defend legal claims.'],
          ['To answer requests about your rights and complaints', 'Our legal duties.'],
        ]} />
        <p>We do not sell personal information. We do not use it for advertising. We do not use analytics or tracking tools.</p>
      </Section>

      <Section title="AI features">
        <p>Some features send farm records to an AI model to work. This can include personal information.</p>
        <ul>
          <li><b>The assistant:</b> your question, recent messages in the chat, the page you are on, a summary of your farm (such as your name, customer names, coming orders and money owed), its saved notes, and other records it looks up to answer. That can include customers’ contact details, addresses and notes, and staff names.</li>
          <li><b>Spreadsheets you upload:</b> what is in their cells, so it can work out what each column means. That can include customers’ names and contact details, amounts, and anything else in those files. The uploaded copy is deleted once the records are added, or when you upload again.</li>
          <li><b>Suggested questions:</b> when you open the assistant, it may send a short list of the day’s jobs, reminders and preferences to put them in order.</li>
          <li><b>Tidying its notes:</b> after a chat, about once a week, it may send the saved notes to be reorganised.</li>
          <li><b>Order predictions:</b> off until you turn them on. When on, they run again when your records change, using order history, notes and sales figures.</li>
        </ul>
        <p>We send this through OpenRouter to AI model providers. Each request says it may only go to providers that do not keep the data and do not use it to train their models.</p>
        <p>The assistant’s answers and predictions are suggestions. We do not make decisions about anyone by automated means that have a legal or similarly serious effect.</p>
      </Section>

      <Section title="Who we share it with">
        <Terms rows={[
          [HOSTING.provider, `Hosts the app and its database, in ${HOSTING.country}.`],
          ['Cloudflare', 'Serves the farm website and passes your requests on to the app.'],
          ['Stripe', 'Takes payments. We give it your email address and an account reference. Stripe also uses some payment information for its own legal duties and to stop fraud, under its own privacy policy.'],
          ['Resend', 'Sends our account emails.'],
          ['OpenRouter and AI model providers', 'Run the AI features.'],
          ['Google', 'Only if you use Google sign-in, or press a “Map” link. A map link sends that address to Google Maps. Google uses what it receives under its own privacy policy.'],
        ]} />
        <p>The people who run {APP_NAME} can get at stored data when they need to, to run the service, fix a problem or help you. We may also share information with our professional advisers, with authorities when the law requires it, or with a business that takes over the service.</p>
      </Section>

      <Section title="Outside the UK">
        <p>Some suppliers, including Stripe, Resend and OpenRouter, handle information in the United States or other countries. AI model providers may be in other countries too. For transfers out of the UK we rely on UK adequacy rules, such as the UK extension to the EU-US Data Privacy Framework, or on the contract terms the UK regulator has approved for transfers. Ask us if you want to know more about a particular supplier.</p>
      </Section>

      <Section title="How long we keep it">
        <Terms rows={[
          ['Account and farm records', 'While your account exists, even if you stop paying. Delete your account, or ask us to, and they are removed from the live database. That includes the assistant’s notes, their earlier versions and its record of changes.'],
          ['Sign-in sessions', 'A sign-in lasts up to 30 days. The record of it, with IP address and browser, stays until your account is deleted.'],
          ['Sign-ups never confirmed, invitations and reset links', 'The links expire (after 30 minutes to 7 days). Ask us and we will delete the details behind them.'],
          ['Security records', 'We aim to delete them after 90 days. This can include records from a deleted account, which then show only an account reference, IP address and browser.'],
          ['Payment and tax records', 'As long as tax law requires, usually about 6 years, even after you delete your account.'],
          ['Messages to us', 'As long as needed to deal with them and to show what we did.'],
          ['Backups', `Deleted information may stay in backups for up to ${HOSTING.backups}.`],
        ]} />
        <p>The assistant’s chat itself is kept in your browser tab, not in our database. See the <CookiesLink />.</p>
      </Section>

      <Section title="Your rights">
        <p>You can ask us to:</p>
        <ul>
          <li>give you a copy of your information;</li>
          <li>correct it;</li>
          <li>delete it;</li>
          <li>limit how we use it;</li>
          <li>give it to you in a form you can take elsewhere.</li>
        </ul>
        <p><b>You can also object to our using your information where our reason is a legitimate interest.</b></p>
        <p>Email <Email /> or write to the address above. It is free. We will normally answer within one month. Some rights have limits, and we will explain if one applies.</p>
      </Section>

      <Section title="Complaints">
        <p>If you are unhappy with how we have used your information, tell us. Email <Email /> or write to us. We will confirm we have your complaint within 30 days, look into it, keep you updated and tell you the outcome without undue delay.</p>
        <p>You can also complain to the Information Commission, the UK’s data protection regulator, still known as the ICO: <a href="https://ico.org.uk/make-a-complaint/" target="_blank" rel="noreferrer">ico.org.uk/make-a-complaint</a>. It will usually expect you to have raised it with us first.</p>
      </Section>

      <Section title="Changes">
        <p>If we change this notice in an important way, we will tell you. The date at the top shows the latest version.</p>
      </Section>
    </>
  )
}
