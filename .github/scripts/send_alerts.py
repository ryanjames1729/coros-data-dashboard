"""Sends the dashboard's waiting alert emails through Gmail (or any SMTP server).

Run by the hourly workflow after the sync. The dashboard decides when an email is due and
writes it; this script collects what is waiting, sends it, and tells the dashboard what went.

This repository is public, and so is this job's log. The emails say how training is going, so
NOTHING about them is printed: not the text, not the subject, not even whether there was one.
To keep it that way the script does the same work every hour: it signs in to the mail server
and reports back to the dashboard whether or not anything is waiting, and prints the same line
either way. A mail server that cannot be reached or refuses the sign-in therefore fails the
job on any run, not only on one with an email. When that happens the script prints the step
that failed and the mail server's reply code, never the reply text (which can contain
addresses) and never a setting's value.

One case cannot be hidden: a failure at the 'send' step, after a good sign-in, happens only
when there was something to send. It is rare (a refused recipient or a quota), it does not say
whether the email was an alert or a test, and failing loudly there is worth more than hiding it.

Environment:
  DASHBOARD_URL, CRON_SECRET          where to collect from, and the shared secret
  SMTP_USERNAME, SMTP_PASSWORD        the sending account (for Gmail, an app password)
  EMAIL_TO                            where alerts go; several addresses separated by commas
  SMTP_HOST, SMTP_PORT, EMAIL_FROM    optional: smtp.gmail.com, 465, and SMTP_USERNAME
"""

import json
import os
import re
import smtplib
import ssl
import sys
import time
import urllib.request
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

GMAIL_HOSTS = {"smtp.gmail.com", "smtp.googlemail.com"}
INVISIBLE = "\u00a0\u200b\u200c\u200d\ufeff"   # what copy and paste can bring along


def clean(value):
    """A setting without the spaces, line breaks and invisible characters around it."""
    return (value or "").strip().strip(INVISIBLE).strip()


def clean_password(value):
    """Google shows an app password as "abcd efgh ijkl mnop"; the spaces are not part of it."""
    password = clean(value)
    joined = re.sub(rf"[\s{INVISIBLE}]+", "", password)
    return joined if re.fullmatch(r"[A-Za-z]{16}", joined) else password


def call(url, secret, body=None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    request.add_header("x-cron-secret", secret)
    if data:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode())


def build(alert, sender, recipients):
    message = EmailMessage()
    message["Subject"] = alert["subject"]
    message["From"] = sender
    message["To"] = ", ".join(recipients)
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = make_msgid(domain=sender.rsplit("@", 1)[-1] if "@" in sender else None)
    message.set_content(alert["text"])
    return message


def describe(error):
    """What went wrong, safe for a public log: the kind of error and the reply code only."""
    parts = [type(error).__name__]
    code = getattr(error, "smtp_code", None)
    if code:
        parts.append(str(code))
        reply = getattr(error, "smtp_error", b"")
        reply = reply.decode("ascii", "replace") if isinstance(reply, bytes) else str(reply)
        enhanced = re.match(r"\s*(\d\.\d{1,3}\.\d{1,3})\b", reply)
        if enhanced:
            parts.append(enhanced.group(1))
    return " ".join(parts)


def sign_in(server, username, password):
    """Signs in with one method, so a refusal shows as itself.

    smtplib's login() tries a second method after a refusal. If the server has hung up by
    then, the refusal is lost and all that is reported is a dropped connection.
    """
    server.ehlo_or_helo_if_needed()
    offered = server.esmtp_features.get("auth", "").upper().split()
    if "PLAIN" in offered:
        server.user, server.password = username, password
        server.auth("PLAIN", server.auth_plain)
    else:
        server.login(username, password)


def send(alerts, host, ports, username, password, sender, recipients):
    """Signs in, then sends what it can. With nothing to send it still signs in, so the job
    behaves the same every hour. -> (ids delivered, list of what failed, whether it signed in)."""
    delivered = []
    failures = []
    signed_in = False
    # Each port twice: a dropped connection is often gone on the second try.
    attempts = [port for port in ports for _ in range(2)]
    for number, port in enumerate(attempts):
        waiting = [alert for alert in alerts if alert["id"] not in delivered]
        if signed_in and not waiting:
            break
        if number:
            time.sleep(3)
        stage = "connect"
        try:
            context = ssl.create_default_context()
            if port == 465:
                server = smtplib.SMTP_SSL(host, port, timeout=30, context=context)
            else:
                server = smtplib.SMTP(host, port, timeout=30)
            with server:
                if port != 465:
                    stage = "start encryption"
                    server.starttls(context=context)
                stage = "sign in"
                sign_in(server, username, password)
                signed_in = True
                stage = "send"
                for alert in waiting:
                    server.send_message(build(alert, sender, recipients))
                    delivered.append(alert["id"])
        except smtplib.SMTPAuthenticationError as error:
            failures.append((port, stage, describe(error)))
            break   # a refused sign-in will be refused again
        except (smtplib.SMTPException, OSError, ValueError) as error:
            failures.append((port, stage, describe(error)))
    return delivered, failures, signed_in


def explain(failures, host, username, password):
    """Hints for the step that failed. Says nothing that depends on a setting's value,
    except its shape where that is the likely fault."""
    port, stage, what = failures[-1]
    gmail = host.lower() in GMAIL_HOSTS
    lines = []
    if "@" not in username:
        lines.append("SMTP_USERNAME must be the full address, for example name@gmail.com.")
    if stage == "connect":
        lines.append("The mail server could not be reached. If SMTP_HOST or SMTP_PORT is set, check them; "
                     "otherwise run the job again.")
    elif stage == "sign in":
        if gmail:
            lines.append("SMTP_PASSWORD must be an app password made for the SMTP_USERNAME account "
                         "(Google Account > Security > 2-Step Verification > App passwords): 16 letters. "
                         "The account's normal password is refused.")
            if not re.fullmatch(r"[A-Za-z]{16}", password):
                lines.append("The saved SMTP_PASSWORD is not 16 letters.")
            lines.append("A school or work Google account only accepts app passwords if its administrator "
                         "allows them. A personal Gmail account as the sender avoids that.")
        else:
            lines.append("Check SMTP_USERNAME and SMTP_PASSWORD for this mail server.")
    elif stage == "send":
        lines.append("The sign-in worked; the server refused the message. Check EMAIL_TO and EMAIL_FROM.")
    return lines


def main():
    env = os.environ
    base = clean(env.get("DASHBOARD_URL")).rstrip("/")
    secret = clean(env.get("CRON_SECRET"))
    username = clean(env.get("SMTP_USERNAME"))
    password = clean_password(env.get("SMTP_PASSWORD"))
    recipients = [address for address in re.split(rf"[\s,;{INVISIBLE}]+", env.get("EMAIL_TO", "")) if address]
    if not (base and secret):
        print("Alert step skipped: the dashboard address or CRON_SECRET is not set.")
        return 0
    if not (username and password and recipients):
        print("::notice::Alert emails are not set up. Add the SMTP_USERNAME, SMTP_PASSWORD and EMAIL_TO "
              "repository secrets to turn them on (see the README).")
        return 0

    try:
        alerts = call(f"{base}/api/alerts/outbox", secret).get("alerts", [])
    except Exception as error:  # the reason is safe to show: it is about the connection, not the content
        print(f"::error::Could not collect alerts from the dashboard ({type(error).__name__}).")
        return 1

    delivered = []
    failures = []
    signed_in = False
    host = clean(env.get("SMTP_HOST")) or "smtp.gmail.com"
    sender = clean(env.get("EMAIL_FROM")) or username
    try:
        chosen = clean(env.get("SMTP_PORT"))
        ports = [int(chosen)] if chosen else [465]
        # Gmail answers on both; if one is in trouble the other often is not.
        if not chosen and host.lower() in GMAIL_HOSTS:
            ports.append(587)
        delivered, failures, signed_in = send(alerts, host, ports, username, password, sender, recipients)
    except ValueError:
        failures = [(0, "connect", "SMTP_PORT is not a number")]

    # Reported every run, with an empty list when nothing went, so this step is the same too.
    reported = True
    try:
        call(f"{base}/api/alerts/delivered", secret, {"ids": delivered})
    except Exception as error:
        reported = False
        print(f"::error::Could not report back to the dashboard ({type(error).__name__}).")

    if not signed_in or len(delivered) < len(alerts):
        for port, stage, what in failures:
            print(f"Attempt on port {port}: failed at '{stage}' ({what}).")
        port, stage, what = failures[-1]
        print(f"::error::The alert step failed at '{stage}' ({what}). The dashboard keeps anything unsent "
              "for the next run.")
        for line in explain(failures, host, username, password):
            print(f"::notice::{line}")
        return 1
    if not reported:
        return 1
    print("Alert step finished.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
