import { APP_NAME } from '../../shared/app.js'
import { Email, PrivacyLink, Section, Terms, Who } from './parts.jsx'

export default function Cookies() {
  return (
    <>
      <p>{APP_NAME} only stores what it needs to work. There are no advertising, analytics or tracking cookies, so we do not show a cookie pop-up.</p>

      <Section title="Cookies we set">
        <Terms rows={[
          ['mg_refresh', 'Keeps you signed in. Set when you sign in. Ends when you sign out, after 14 days without use, and in any case after 30 days.'],
          ['mg_oauth', 'Only if you choose Google sign-in. Checks that the reply from Google is the one you asked for. Lasts up to 10 minutes.'],
        ]} />
        <p>Scripts on the page cannot read either cookie.</p>
      </Section>

      <Section title="Other storage in your browser">
        <Terms rows={[
          ['agent-chat (session storage)', 'Keeps your chat with the assistant while the tab is open, so it is not lost when you move around or reload. It is set when you use the app. Closing the tab removes it. Signing out does not, so close the tab on a shared computer.'],
        ]} />
      </Section>

      <Section title="Other websites">
        <p>If you go to Stripe to pay, to Google to sign in, or open a map, those websites set their own cookies on their own pages. Their notices explain them.</p>
      </Section>

      <Section title="Turning them off">
        <p>You can block or delete cookies in your browser settings. Without the sign-in cookie you cannot stay signed in.</p>
        <p>More in our <PrivacyLink />. Questions: <Email />.</p>
      </Section>
      <Who />
    </>
  )
}
