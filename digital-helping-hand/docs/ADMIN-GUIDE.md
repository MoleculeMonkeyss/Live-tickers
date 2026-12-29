# Admin guide

Sign in at `your-website/admin`. You stay signed in for 12 hours.

## Turn on two-step sign-in first

Run `npm run setup-2fa`, scan the code with an authenticator app, and restart the site. To change your password, run `npm run set-password` and restart.

## When a request arrives

1. You get an email. Open the request from the **Requests** page. New activity is marked **New** and listed first.
2. Read the instructions. Download files one by one, or use **Download all (ZIP)**. Open them with your antivirus on.
3. Set the status to **Under Review** or **In Progress**. Leave “Email the customer” ticked if you want them to know.

## Asking a question

Under **Conversation**, type your question and choose **A question**. The status becomes *Waiting for Your Reply* and the customer gets a link. When they reply, it goes back to *Under Review* and you get an email.

## Internal notes

Anything under **Internal notes** is only for you. It never appears on the customer’s page or in the CSV export.

## Delivering finished work

1. Under **Deliver finished work**, choose the files and write a short message.
2. Leave **Mark this request as Completed** ticked, or untick it to share a draft.
3. Press **Deliver to customer**. Files stay hidden from the customer until you press this.

Sent the wrong file? Delete it under **Files**, then deliver the right one.

## Private links

Under **Customer’s private link** you can email the link again, turn it off, or make a new one. A new link stops the old one straight away. Customers can also ask for their link with **Find my request**.

## Donations

- Turn methods on in **Donations**. A method only shows once its details are complete.
- When a customer says they’ve donated, it is marked **Not yet confirmed**. Check your own bank, PayPal or wallet, then press **I’ve received it**. A proof of payment is not proof that the money arrived.
- PayPal donations are not detected. Use **Record a donation you’ve received**.
- For cryptocurrency, enter only a public receiving address. Scan the QR code with your own wallet and send a small test amount first.
- To charge for some work, turn on **Paid services** in Settings. You can then add an agreed price to a request.

## Searching and exporting

Search by name, email, reference or words in the request, and filter by status and date. **Export to CSV** follows the filters you have chosen. The file holds personal information, so store it safely and delete it when you’re done.

## Deleting

Old files and requests are deleted by the rules in **Settings**, checked every hour. The starting values are: files 30 days after a request is finished, records after 365 days, and quiet unfinished requests after 180 days. You can also delete a file, all files, or a whole request from its page. Deleting can’t be undone, and it doesn’t reach your backups or copies on your computer.

## Privacy requests

If someone asks what you hold about them, search for their email address. If they want it deleted, use **Delete the whole request**, then remove your own copies.

## If emails fail

Failed emails appear at the top of the **Requests** page with the reason. The site tries for about a day and a half, then you can press **Try again**.
