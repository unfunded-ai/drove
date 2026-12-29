<p align="center"><img src="docs/computer.webp" alt="Drove on a computer: today and the whole week side by side" width="820"></p>

<h1 align="center">Drove</h1>

<p align="center"><b>A free mileage book that fills itself in. Open it at each stop. Send the report when it’s due.</b></p>

<p align="center"><a href="https://unfunded.ai/drove/"><b>unfunded.ai/drove</b></a> · <a href="https://unfunded.ai/drove/#try">Try it with a made-up week</a> · <a href="https://unfunded.ai/drove/setup/">How to use it</a> · iPhone or Android</p>

---

Nobody wants to write down every trip. When the report is due you try to remember where you went and how far it was. You guess, you forget trips, and money you are owed never gets paid back.

**Open Drove when you get to a job. That is all.** It saves the trip from your last stop and works out the road miles. When the report is due, one tap makes a PDF or a spreadsheet for your boss or your accountant. Rather type your trips yourself? It does that too.

Nothing of yours is kept on a server, and there is no account and no company dashboard. So nobody can see where you drove. Your boss sees the report you choose to send, with the Work trips in it, and nothing else.

## What it does

<img src="docs/phone.webp" alt="Drove on a phone: a trip that was just logged, and the week below it" width="230" align="right">

- **Opening it is the log.** It looks where you are only at that moment. It never runs in the background and never follows you.
- **Work or personal.** Trips start as Work. One tap to change.
- **Knows where you work.** Type the address of your place of work, or leave it empty. The drive straight between home and work stays out of the report. Every other drive goes in, also when you drive home from another place.
- **Knows your places.** Home, the yard, the buildings you go to every week, and the miles between them.
- **Fixes itself.** Add a trip you forgot, or a stop you missed, and the trips around it are put right.
- **The report.** One week, two weeks, a month, or any dates. Every Work trip, the miles and the money, at the IRS rate for that date or the rate your company pays.
- **English or Spanish,** the report too. On unfunded.ai, what you typed under Why is translated when the report is in another language than the app.
- **Guide me** shows each button, in plain words.

## Use it

At [unfunded.ai/drove](https://unfunded.ai/drove/), put it on your Home Screen. The page shows you where to tap.

To run your own copy, put this folder on any web space that has https (a browser gives the location only to a secure page). To try it on your own computer, run `python3 -m http.server` in this folder and open `http://localhost:8000/Drove.html`. Add `?demo` to the address for the made-up week.

## What is here

Plain JavaScript. No framework, no build step, nothing to install on a server. On unfunded.ai itself, Cloudflare counts page views, without cookies, and opening Drove asks for one empty address (`/opened/drove`), so the openings can be counted. No place, trip or name is in it. A copy anywhere else does neither. How unfunded.ai counts: [Privacy](https://unfunded.ai/license/#privacy).

- `drove.js` is the whole app. `drove-es.js` is the Spanish. `drove.css` is the look. `drove-how.js` and `drove-how.css` are the three moving pictures that show how it works. `when-you-park-en.png` and `when-you-park-es.png` are the three steps as a picture, which Help can send to somebody. The search in Help (`askHelp` in `drove.js`) understands a whole question, runs in the app and sends nothing. `sw.js` keeps the app's own files for offline use.
- Trips stay in the browser's storage on the phone. Once a month Drove asks for a backup file.
- To find an address and the road miles, Drove asks two free services: [Nominatim](https://nominatim.org/) from OpenStreetMap and the [OSRM](https://project-osrm.org/) route server. They get the address or place you typed and the two map points, never a name. Every answer is remembered, and each service is asked at most once a second. Please keep it that way in your copy.
- When a map service does not answer, Drove says so and lets you type the miles.
- When you send a report in another language than you use Drove in, only the words you typed under Why go to unfunded.ai, to be translated by Gemma from Google on [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/). Nothing is kept. If no answer comes within a few seconds, the report goes out with the words as typed. A copy anywhere else sends nothing and leaves the words as they are.

Addresses and miles © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. The PDF is made with [jsPDF](https://github.com/parallax/jsPDF) (MIT). The names, addresses and trips in the made-up week are invented.

---

<p align="center"><a href="https://unfunded.ai/drove/"><b>unfunded.ai/drove</b></a> · <a href="https://unfunded.ai/apps/">All the apps</a> · <a href="https://unfunded.ai/journal/">Journal</a> · <a href="LICENSE">License</a></p>

<p align="center">Free (PolyForm Noncommercial 1.0.0, with one added permission): use it for the miles you drive for your own work or business; read it, change it, share it, just don't sell the app.<br>Made at <a href="https://unfunded.ai"><b>unfunded.ai</b></a>. Real software by one person. AI writes the code: <a href="https://unfunded.ai/about/">how it is made</a>.</p>
