# Voice-note helper (optional, runs on your computer)

Turns the MD's voice notes (for example from WhatsApp) into text **on your own computer, for free**, and sends the text to MD Desk's **Voice notes inbox**. You then work on it from your phone.

- No account, no payment, no GPU. Works offline after the first run (except sending the text to MD Desk).
- Uses the open-source [faster-whisper](https://github.com/SYSTRAN/faster-whisper) speech-to-text library. Audio never leaves your computer.
- Transcripts are **suggestions**. Accents, local names and mixed languages (for example Pidgin) will have mistakes, so always read before using. Nothing goes to the MD automatically.

---

## First-time setup (about 10 minutes, on good Wi-Fi)

1. **Python:** install it from python.org/downloads if you haven't. On a Mac, afterwards open **Applications › Python 3.x** and double-click **Install Certificates.command**.
2. On a Mac, open the `whisper-helper` folder in Finder and **double-click `start.command`**. On Windows, double-click `start.bat`.
   - If macOS says it "can't be opened because it is from an unidentified developer": **right-click** `start.command` › **Open** › **Open**. You only need to do this once.
3. The first time, it copies `.env.example` to `.env` and opens it. Fill in:
   - `MD_DESK_URL=https://your-app.vercel.app` (your live address)
   - `INBOX_API_KEY=`: the same value as `INBOX_API_KEY` in Vercel.
   - `ORG_NAME=` (optional): your organisation's name, used as a spelling hint.
   Save (**Cmd+S**) and close TextEdit.
4. Double-click `start.command` again. It sets itself up (a few minutes the first time), checks the connection, then downloads the speech model (about 460 MB for `small`) the first time a voice note arrives.
5. When you see **"Watching … Drop voice notes in there"**, it's ready.

## Every day

1. Start the helper: double-click `start.command`. Leave the black Terminal window open (you can minimise it).
2. On **WhatsApp Web or Desktop**, open the MD's chat, click the **⌄** on the voice note (or right-click it) › **Download**.
3. Drag the downloaded file into `whisper-helper/inbox`.
4. In a minute or two the text appears in MD Desk › **Inbox** (you get a notification). The audio moves to `done/`, with a `.txt` copy of the text next to it.

To stop it: click the Terminal window and press **Ctrl+C**, or just close the window.

## Make it more accurate

- **Glossary:** copy `glossary.example.txt` to `glossary.txt` and list your own names (people, branches, suppliers, products), one per line. They are spelled correctly far more often. `glossary.txt` stays on your computer (it is git-ignored); without it, the example file is used.
- **Bigger model:** open `settings.txt` and change `MODEL=small` to `MODEL=medium` (or `large-v3-turbo`). The new model downloads the next time you start. It's slower; see the notes in `settings.txt`.

## Optional: suggested items (off by default)

A small open model running on your computer with [Ollama](https://ollama.com) can read each transcript and suggest follow-ups and decisions, which appear in the inbox under **Suggested items** for you to review and add. It never adds anything by itself.

1. Install Ollama from **ollama.com** (free) and open it.
2. In Terminal run: `ollama pull llama3.2:3b` (about 2 GB, one time).
3. In `settings.txt`, set `OLLAMA_MODEL=llama3.2:3b`, save, and restart the helper.

To turn it off again, clear the value: `OLLAMA_MODEL=`.

The instructions the model gets are in `suggestion_template.txt` (`{transcript}` marks where the transcript goes); edit them to suit your work.

## If something goes wrong

| What you see | What to do |
|---|---|
| `MD Desk refused the key` | `INBOX_API_KEY` in `whisper-helper/.env` must be exactly the same as in Vercel › Settings › Environment Variables. |
| `Can't reach …` | Check your internet and the `MD_DESK_URL` in `.env`. The helper keeps the note and retries. |
| `CERTIFICATE_VERIFY_FAILED` | Run **Install Certificates.command** from Applications › Python 3.x. |
| A note ends up in `failed/` | The file was damaged or had no speech. Try downloading it again from WhatsApp. |
| It seems stuck on the first note | It's downloading the model (about 460 MB for `small`; around 8 minutes at 1 MB/s). Wait, on good Wi-Fi. This only happens once. |
| `You are sending unauthenticated requests to the HF Hub` | Harmless. It just means the model download isn't using an account. Ignore it. |
| Want to start over | Close the window, delete the `.venv` folder in `whisper-helper`, and double-click `start.command`. |

Check the connection without processing anything: in Terminal, `cd` into this folder and run `.venv/bin/python helper.py --check`.
