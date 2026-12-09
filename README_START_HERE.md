# SL TEENS CONNECT (live version)

A real website where teenagers make accounts, post photos, like, comment, join
clubs and chat. Nothing is pretend: everything is saved on the server, so every
member sees the same posts.

## 1. Put it on Replit (first time, no coding needed)

1. Unzip this download on your computer.
2. In Replit, create a new **Python** project and name it `sl-teens-connect`.
3. In the Files panel use the three-dot menu, choose **Upload folder**, and upload
   everything. Keep the folders (`public`, `data`) exactly as they are.
4. **Before anyone else joins**, open **Secrets** (the padlock icon in Replit) and add:
   - Key: `ADMIN_USERNAMES`   Value: the username you will use (for example `issa_admin`)
   Only that username can become admin. Without this, the first account created
   becomes admin, and on a public site that might not be you.
5. Press **Run**. The first run installs what the site needs, then your site opens.
6. Click "Create an account" and sign up with the exact username you put in Secrets.
   You will now see an **Admin** button on your profile page.
7. Press **Deploy / Publish** in Replit and pick the option that keeps a server
   running all the time (Replit's menus change, so ask me if you are unsure).
   Replit then gives you the public link to send on WhatsApp.

## 2. Every week: save a backup

Profile → **Admin** → **Download backup**. This saves all accounts and posts in one
file. Keep it somewhere safe. (Photos live in the `data/uploads` folder.)
Replit can reset files when a site is re-published, so do not skip this.

## 3. Running it safely (please read)

- Ask 2 or 3 trusted adults (teachers, youth leaders) to help moderate. Check the
  Admin page every day. Posts reported by 3 different people are hidden automatically
  until an admin reviews them.
- The 👋 rule is enforced by the server: nobody can type to someone until that
  person accepts. Members can also block and report people from the chat menu.
- The site cannot check anyone's real age. Tell members never to share phone numbers,
  addresses or passwords, and to tell a trusted adult if anyone makes them uncomfortable.
- Photos are re-saved without hidden data such as GPS location.
- Members can delete their own account (Profile → Delete my account).
- Check local rules about children's data and online safety before you launch widely.

## 4. Easy changes

- Blocked words: `BAD_WORDS` near the top of `main.py` (add Krio words).
- Starter clubs: `STARTER_CLUBS` in `main.py` (only used the first time).
- Colours and look: top of `public/style.css`.
- Opening screen time: `SPLASH_MS` at the top of `public/app.js`.

## What is inside

- `main.py`            the server (accounts, posts, photos, clubs, chat, reports, admin)
- `public/`            the pages people see (`index.html`, `style.css`, `app.js`)
- `data/`              created automatically: the database and uploaded photos
- `requirements.txt`   tools Replit installs for you
