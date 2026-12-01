# Google Cloud OAuth 2.0 Setup

GDriveS3 accesses Google Drive using standard OAuth 2.0 `drive.file` and `userinfo.email` scopes, so it only accesses folders and files created by GDriveS3 itself.

---

## Step-by-Step Configuration

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a new project (or select an existing one).
2. Go to **APIs & Services → Library**, search for **Google Drive API**, and click **Enable**.
3. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External** (or **Internal** if using Google Workspace).
   - Fill in the **App name** (e.g., `GDriveS3`) and **User support email**.
   - While the app is in **Testing** status, add every Google account email you plan to link under **Test users**.
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Select **Application type**: **Web application**.
   - Under **Authorized redirect URIs**, add your callback URL:
     - **Local**: `http://localhost:8787/api/accounts/callback`
     - **Production**: `https://panel.yourdomain.com/api/accounts/callback`
5. Copy the **Client ID** and **Client Secret** into `.env`:

```env
GDRIVES3_GOOGLE_CLIENT_ID="xxx.apps.googleusercontent.com"
GDRIVES3_GOOGLE_CLIENT_SECRET="GOCSPX-xxx"
GDRIVES3_GOOGLE_REDIRECT_URI="https://panel.yourdomain.com/api/accounts/callback"
```

---

## Avoiding the 7-Day Token Expiration

> [!WARNING]
> Google Cloud OAuth apps left in **Testing** mode automatically expire OAuth refresh tokens every **7 days**, causing linked Drive accounts to switch to `revoked` status.

For long-running pools:
- Publish the consent screen to **In Production** (you do not need Google verification just for your own personal test accounts if you proceed past the unverified app screen once during linking), **or**
- Use **Internal** mode if all accounts belong to your Google Workspace organization.

---

## Re-Linking a Revoked Account

If Google revokes a refresh token or you previously authorized the app without receiving a `refresh_token`:
1. Visit [Google Account Third-Party Connections](https://myaccount.google.com/permissions) and remove access for your GDriveS3 OAuth app.
2. Return to **Google Drive Pool** in GDriveS3 and click **+ Tautkan Akun** again (`prompt=consent&access_type=offline`).
