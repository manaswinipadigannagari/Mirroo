import { useEffect, useState, type FormEvent } from "react";
import {
  createAccountBoard,
  addBoardMember,
  getBoardAccess,
  getCurrentAccount,
  listAccountBoards,
  loginAccount,
  logoutAccount,
  registerAccount,
  requestPasswordReset,
  resetPassword,
  type AccountUser,
} from "../services/account";
import type { Board } from "../types/board";

type AccountPageMode = "login" | "signup" | "forgot" | "reset" | "profile";

const pageTitles: Record<AccountPageMode, string> = {
  login: "Welcome back",
  signup: "Create your Mirro account",
  forgot: "Reset your password",
  reset: "Choose a new password",
  profile: "Your account",
};

export function AccountPage({ mode }: { mode: AccountPageMode }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newBoardName, setNewBoardName] = useState("");
  const [account, setAccount] = useState<AccountUser | null>(null);
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardRoles, setBoardRoles] = useState<Record<string, string>>({});
  const [inviteEmails, setInviteEmails] = useState<Record<string, string>>({});
  const [inviteRoles, setInviteRoles] = useState<Record<string, "editor" | "commenter" | "viewer">>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== "profile") return;
    let active = true;
    void getCurrentAccount().then(async (identity) => {
      if (!active) return;
      setAccount(identity);
      if (identity) {
        const accountBoards = await listAccountBoards();
        if (!active) return;
        setBoards(accountBoards);
        const roles = await Promise.all(accountBoards.map(async (board) =>
          [board.id, (await getBoardAccess(board.id)).role] as const,
        ));
        if (active) setBoardRoles(Object.fromEntries(roles));
      }
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load your profile.");
    });
    return () => { active = false; };
  }, [mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);
    try {
      if (mode === "signup") {
        await registerAccount({ name, email, password });
        window.location.assign("/profile");
      } else if (mode === "login") {
        await loginAccount({ email, password });
        window.location.assign("/profile");
      } else if (mode === "forgot") {
        const result = await requestPasswordReset(email);
        const devLink = result.resetToken
          ? ` Development reset link: /reset-password?token=${encodeURIComponent(result.resetToken)}`
          : "";
        setMessage(`${result.message}${devLink}`);
      } else if (mode === "reset") {
        const token = new URLSearchParams(window.location.search).get("token") || "";
        const result = await resetPassword(token, password);
        setMessage(result.message);
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to complete this request.");
    } finally {
      setBusy(false);
    }
  }

  async function createBoard(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newBoardName.trim()) return;
    setError("");
    setBusy(true);
    try {
      const board = await createAccountBoard(newBoardName.trim());
      window.location.assign(`/?accountBoard=${encodeURIComponent(board.id)}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create the board.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setError("");
    try {
      await logoutAccount();
      window.location.assign("/login");
    } catch (logoutError) {
      setError(logoutError instanceof Error ? logoutError.message : "Unable to sign out.");
    }
  }

  async function inviteMember(boardId: string, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const inviteEmail = inviteEmails[boardId]?.trim();
    if (!inviteEmail) return;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await addBoardMember(boardId, inviteEmail, inviteRoles[boardId] || "editor");
      setInviteEmails((values) => ({ ...values, [boardId]: "" }));
      setMessage(`Invitation role saved for ${inviteEmail}.`);
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Unable to update this collaborator.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="account-page">
      <a className="brand account-brand" href="/">mirro<span>.</span></a>
      <section className="account-card">
        <h1>{pageTitles[mode]}</h1>
        {mode === "profile" ? (
          account ? (
            <>
              <p className="account-subtitle">Signed in as {account.name} · {account.email}</p>
              <form className="account-form board-create-form" onSubmit={(event) => void createBoard(event)}>
                <label htmlFor="board-name">Create a whiteboard</label>
                <input id="board-name" maxLength={80} onChange={(event) => setNewBoardName(event.target.value)} value={newBoardName} />
                <button className="primary-button" disabled={busy || !newBoardName.trim()} type="submit">Create board</button>
              </form>
              <h2 className="account-section-title">Your boards</h2>
              <div className="account-board-list">
                {boards.map((board) => (
                  <article className="account-board" key={board.id}>
                    <div className="account-board-heading">
                      <a href={`/?accountBoard=${encodeURIComponent(board.id)}`}>{board.name}</a>
                      <span>{boardRoles[board.id] || "member"} · {board.stickyNotes.length + board.shapes.length + board.comments.length} items</span>
                    </div>
                    {boardRoles[board.id] === "owner" && (
                      <form className="invite-form" onSubmit={(event) => void inviteMember(board.id, event)}>
                        <input
                          aria-label={`Collaborator email for ${board.name}`}
                          onChange={(event) => setInviteEmails((values) => ({ ...values, [board.id]: event.target.value }))}
                          placeholder="Collaborator email"
                          type="email"
                          value={inviteEmails[board.id] || ""}
                        />
                        <select
                          aria-label={`Collaborator role for ${board.name}`}
                          onChange={(event) => setInviteRoles((values) => ({
                            ...values,
                            [board.id]: event.target.value as "editor" | "commenter" | "viewer",
                          }))}
                          value={inviteRoles[board.id] || "editor"}
                        >
                          <option value="editor">Editor</option>
                          <option value="commenter">Commenter</option>
                          <option value="viewer">Viewer</option>
                        </select>
                        <button disabled={busy || !inviteEmails[board.id]?.trim()} type="submit">Add</button>
                      </form>
                    )}
                  </article>
                ))}
                {!boards.length && <p className="account-empty">No boards yet.</p>}
              </div>
              <button className="secondary-button" onClick={() => void signOut()} type="button">Sign out</button>
            </>
          ) : (
            <p className="account-subtitle">Sign in to view your account and boards.</p>
          )
        ) : (
          <>
            <p className="account-subtitle">
              {mode === "login" && "Sign in to continue to your boards."}
              {mode === "signup" && "Your boards and collaborators, together."}
              {mode === "forgot" && "We’ll send reset instructions if this email has an account."}
              {mode === "reset" && "Reset links expire after 30 minutes."}
            </p>
            <form className="account-form" onSubmit={(event) => void submit(event)}>
              {mode === "signup" && (
                <label>
                  Name
                  <input autoComplete="name" maxLength={80} onChange={(event) => setName(event.target.value)} required value={name} />
                </label>
              )}
              {mode !== "reset" && (
                <label>
                  Email
                  <input autoComplete="email" onChange={(event) => setEmail(event.target.value)} required type="email" value={email} />
                </label>
              )}
              {mode !== "forgot" && (
                <label>
                  {mode === "reset" ? "New password" : "Password"}
                  <input
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    minLength={12}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    type="password"
                    value={password}
                  />
                </label>
              )}
              <button className="primary-button" disabled={busy} type="submit">
                {busy ? "Please wait…" : mode === "signup" ? "Create account" : mode === "login" ? "Sign in" : mode === "forgot" ? "Send reset link" : "Update password"}
              </button>
            </form>
            {mode === "login" && <a className="account-inline-link" href="/forgot-password">Forgot password?</a>}
            {mode === "login" && <p className="account-switch">New to Mirro? <a href="/signup">Create an account</a></p>}
            {mode === "signup" && <p className="account-switch">Already registered? <a href="/login">Sign in</a></p>}
            {mode === "forgot" && <p className="account-switch"><a href="/login">Back to sign in</a></p>}
            {mode === "reset" && <p className="account-switch"><a href="/login">Sign in</a></p>}
          </>
        )}
        {message && <p className="account-success" role="status">{message}</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
      </section>
    </main>
  );
}
