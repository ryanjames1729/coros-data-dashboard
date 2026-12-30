"""Sends the dashboard's waiting alert emails through Gmail (or any SMTP server).

Run by the hourly workflow after the sync. The dashboard decides when an email is due and
writes it; this script collects what is waiting, sends it, and tells the dashboard what went.

This repository is public, and so is this job's log. The emails say how training is going, so
NOTHING about them is printed: not the text, not the subject, not even whether there was one.
The script prints the same line whether it sent nothing or several.

Environment:
  DASHBOARD_URL, CRON_SECRET          where to collect from, and the shared secret
  SMTP_USERNAME, SMTP_PASSWORD        the sending account (for Gmail, an app password)
  EMAIL_TO                            where alerts go; several addresses separated by commas
  SMTP_HOST, SMTP_PORT, EMAIL_FROM    optional: smtp.gmail.com, 465, and SMTP_USERNAME
"""

import json
import os
import smtplib
import ssl
import sys
import urllib.request
from email.message import EmailMessage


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
    message.set_content(alert["text"])
    return message


def main():
    env = os.environ
    base = env.get("DASHBOARD_URL", "").rstrip("/")
    secret = env.get("CRON_SECRET", "")
    username = env.get("SMTP_USERNAME", "")
    password = env.get("SMTP_PASSWORD", "")
    recipients = [address.strip() for address in env.get("EMAIL_TO", "").split(",") if address.strip()]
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
    failure = None
    if alerts:
        host = env.get("SMTP_HOST") or "smtp.gmail.com"
        sender = env.get("EMAIL_FROM") or username
        try:
            port = int(env.get("SMTP_PORT") or 465)
            if port == 465:
                server = smtplib.SMTP_SSL(host, port, timeout=30, context=ssl.create_default_context())
            else:
                server = smtplib.SMTP(host, port, timeout=30)
                server.starttls(context=ssl.create_default_context())
            with server:
                server.login(username, password)
                for alert in alerts:
                    server.send_message(build(alert, sender, recipients))
                    delivered.append(alert["id"])
        except Exception as error:
            failure = type(error).__name__

    if delivered:
        try:
            call(f"{base}/api/alerts/delivered", secret, {"ids": delivered})
        except Exception as error:
            failure = failure or type(error).__name__

    if failure:
        print(f"::error::The alert step failed ({failure}). Check the SMTP secrets; the dashboard keeps "
              "anything unsent for the next run.")
        return 1
    print("Alert step finished.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
