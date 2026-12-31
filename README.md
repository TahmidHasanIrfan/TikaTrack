# TikaTrack demo, version 3

A small web demo for phones. It registers a family with a parent's face, finds
the family again by scanning that face, shows their children, and records
vaccine doses. It is a demo only and is not connected to e-Tracker or any
government system.

## AI help

The code in this demo was written with the help of an AI assistant (Claude).
Changes made by the student: (list your own changes here)

## How it works

1. The camera finds a face and marks 68 points on it.
2. A ready-made face model turns the face into 128 numbers, a "face pattern".
   Every scan first asks for a look from the front, then for both eyes closed
   and opened again (see "The eye check").
   Three patterns are saved for each parent: front, one side, the other side.
   Each side step counts only when the 68 points show the head is really turned
   that way and held for 0.6 seconds. Someone who can't turn can save the
   front only, and the screen says so. The photo is not saved.
3. A search takes three new looks from the front, does the eye check, and
   measures the distance between their numbers and every saved pattern. 0 means identical. At or below 0.50 the
   demo suggests a match. Above that it says "No match".
4. A person confirms the name before a record opens.
5. Everything stays in the phone's browser, encrypted with AES-GCM. Nothing is
   sent to a server. Records from versions 1 and 2 still open.

## The eye check (new in version 3)

In version 2, a photo of a face could pass if the camera was moved around it.
Now the demo cuts a small grey picture of each eye and compares it with how the
eye looked open. The score is 1 when they are the same.

- Closed: both eyes score below 0.88 for at least 0.4 seconds and 3 frames.
- Open again: at least one eye scores above 0.92, twice in a row.
- The nose and mouth must still look the same (above 0.80) and the face shape
  must not change by more than 12%. If they change, it was movement, not eyes.
- The face that opens its eyes must match the face from the first step.

A still photo can't close its eyes, so it stops at this step.

## Known limits

- The eye check isn't proof of a live person. A video of someone closing their
  eyes could pass, and so could other tricks. It was checked with only a few
  faces.
- Some people can't do the eye check. Dim light, strong glasses or a covered
  face can also stop it. Searching by name is the way round it. Registering in
  this demo still needs the check.
- Relatives can look alike to the model.
- Anyone who can open this page on the same phone can open the records.
- Records stay in one browser on one phone. There is no NFC card and no sync.
- The vaccine schedule is for the demo. It is not medical advice.

## Three easy changes

1. How strict matching is: in `app.js`, change `MATCH_LIMIT = 0.5`.
   Lower is stricter.
2. The colours: in `style.css`, change `--main` and `--accent` at the top.
3. The words: in `app.js`, search for a sentence you see on the screen and
   type your own between the quote marks. Bangla works too.

After a change, also raise the number in `sw.js` ("tikatrack-v3" to "tikatrack-v4").

## Made with

- face-api by Vladimir Mandic and Vincent Mühler, MIT licence (`face-api.js`, `models/`)
- Hind Siliguri font by Indian Type Foundry, SIL Open Font License 1.1
