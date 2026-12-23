import { createAuthClient } from "better-auth/react";
import type { ProjectData } from "@/types/timeline";

export const authClient = createAuthClient({
  basePath: "/api/auth",
});

export type MemberRole = "owner" | "editor" | "viewer";

export interface PresenceUser {
  userId: string;
  name: string;
  role: MemberRole;
  color: string;
}

export interface CollaboratorCursor {
  userId: string;
  name: string;
  color: string;
  pageId: number | null;
  rowId: string | null;
  updatedAt: number;
}

export interface CloudProjectMeta {
  id: string;
  name: string;
  workspaceId?: string | null;
  workspaceName?: string | null;
  role?: MemberRole;
  version?: number;
  lastEditedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  ownerId: string;
  role: MemberRole;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMember {
  userId: string;
  name: string;
  email: string;
  role: MemberRole;
  joinedAt: string;
}

export interface WorkspaceInvite {
  id: string;
  email: string | null;
  role: "editor" | "viewer";
  token: string;
  expiresAt: string;
  createdAt: string;
}

export interface WorkspaceDetail {
  workspace: {
    id: string;
    name: string;
    ownerId: string;
  };
  myRole: MemberRole;
  members: WorkspaceMember[];
  invites: WorkspaceInvite[];
}

export interface HealthStatus {
  ok: boolean;
  googleEnabled: boolean;
  turnstileEnabled: boolean;
  turnstileSiteKey: string | null;
}

export async function fetchHealthStatus(): Promise<HealthStatus> {
  const fallback: HealthStatus = {
    ok: false,
    googleEnabled: false,
    turnstileEnabled: false,
    turnstileSiteKey: null,
  };
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return fallback;
    const data = (await res.json()) as Partial<HealthStatus>;
    return {
      ok: Boolean(data.ok),
      googleEnabled: Boolean(data.googleEnabled),
      turnstileEnabled: Boolean(data.turnstileEnabled && data.turnstileSiteKey),
      turnstileSiteKey: data.turnstileSiteKey || null,
    };
  } catch {
    return fallback;
  }
}

export async function listCloudProjects(): Promise<CloudProjectMeta[]> {
  const res = await fetch("/api/projects", { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load cloud projects");
  const json = (await res.json()) as { projects: CloudProjectMeta[] };
  return json.projects || [];
}

export async function saveCloudProject(
  id: string | null,
  project: ProjectData,
  opts?: { workspaceId?: string | null; expectedVersion?: number }
): Promise<{
  id: string;
  name: string;
  workspaceId?: string | null;
  version: number;
  updatedAt: string;
}> {
  const res = await fetch("/api/projects", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: id || undefined,
      name: project.pages[0]?.title || project.name || "Timeline Project",
      workspaceId: opts?.workspaceId,
      expectedVersion: opts?.expectedVersion,
      data: project,
    }),
  });
  if (res.status === 409) {
    throw new Error("CONFLICT");
  }
  if (!res.ok) throw new Error("Failed to save cloud project");
  return (await res.json()) as {
    id: string;
    name: string;
    workspaceId?: string | null;
    version: number;
    updatedAt: string;
  };
}

export async function loadCloudProject(id: string): Promise<{
  id: string;
  name: string;
  workspaceId?: string | null;
  role?: MemberRole;
  version?: number;
  lastEditedBy?: string | null;
  data: ProjectData;
}> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to load cloud project");
  return (await res.json()) as {
    id: string;
    name: string;
    workspaceId?: string | null;
    role?: MemberRole;
    version?: number;
    lastEditedBy?: string | null;
    data: ProjectData;
  };
}

export async function loadPublicProject(id: string): Promise<{
  id: string;
  name: string;
  version: number;
  updatedAt: string;
  data: ProjectData;
}> {
  const res = await fetch(`/api/public/projects/${encodeURIComponent(id)}`);
  if (res.status === 403) {
    throw new Error("PRIVATE_PROJECT");
  }
  if (!res.ok) {
    throw new Error("NOT_FOUND");
  }
  return (await res.json()) as {
    id: string;
    name: string;
    version: number;
    updatedAt: string;
    data: ProjectData;
  };
}

export async function deleteCloudProject(id: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to delete cloud project");
}

export async function listWorkspaces(): Promise<WorkspaceSummary[]> {
  const res = await fetch("/api/workspaces", { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load workspaces");
  const json = (await res.json()) as { workspaces: WorkspaceSummary[] };
  return json.workspaces || [];
}

export async function createWorkspace(name: string): Promise<WorkspaceSummary> {
  const res = await fetch("/api/workspaces", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error("Failed to create workspace");
  const json = (await res.json()) as { workspace: WorkspaceSummary };
  return json.workspace;
}

export async function getWorkspaceDetail(wsId: string): Promise<WorkspaceDetail> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to fetch workspace details");
  return (await res.json()) as WorkspaceDetail;
}

export async function createWorkspaceInvite(
  wsId: string,
  role: "editor" | "viewer",
  email?: string
): Promise<WorkspaceInvite> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(wsId)}/invites`,
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role, email: email?.trim() || undefined }),
    }
  );
  if (!res.ok) throw new Error("Failed to create invite");
  const json = (await res.json()) as { invite: WorkspaceInvite };
  return json.invite;
}

export async function revokeWorkspaceInvite(
  wsId: string,
  inviteId: string
): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(wsId)}/invites/${encodeURIComponent(inviteId)}`,
    { method: "DELETE", credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to revoke invite");
}

export async function updateMemberRole(
  wsId: string,
  memberId: string,
  role: "editor" | "viewer"
): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(wsId)}/members/${encodeURIComponent(memberId)}`,
    {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role }),
    }
  );
  if (!res.ok) throw new Error("Failed to update role");
}

export async function removeWorkspaceMember(
  wsId: string,
  memberId: string
): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(wsId)}/members/${encodeURIComponent(memberId)}`,
    { method: "DELETE", credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to remove member");
}

export async function acceptWorkspaceInvite(token: string): Promise<{
  workspaceId: string;
  workspaceName: string;
  role: MemberRole;
}> {
  const res = await fetch(
    `/api/invites/${encodeURIComponent(token)}/accept`,
    { method: "POST", credentials: "include" }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Failed to accept invite");
  }
  return (await res.json()) as {
    workspaceId: string;
    workspaceName: string;
    role: MemberRole;
  };
}

export type GeneralAccess = "restricted" | "anyone";

export interface ProjectShareMember {
  userId: string;
  name: string;
  email: string;
  role: "editor" | "viewer";
  addedAt: string;
}

export interface ProjectSharingInfo {
  project: {
    id: string;
    name: string;
    generalAccess: GeneralAccess;
    generalRole: "editor" | "viewer";
    role: MemberRole;
  };
  owner: {
    userId: string;
    name: string;
    email: string;
  };
  members: ProjectShareMember[];
}

export async function getProjectSharing(
  projectId: string
): Promise<ProjectSharingInfo> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sharing`,
    { credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to load sharing settings");
  return (await res.json()) as ProjectSharingInfo;
}

export async function addProjectMember(
  projectId: string,
  email: string,
  role: "editor" | "viewer"
): Promise<ProjectShareMember> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sharing/members`,
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Failed to add person");
  }
  const json = (await res.json()) as { member: ProjectShareMember };
  return json.member;
}

export async function updateProjectMemberRole(
  projectId: string,
  memberUserId: string,
  role: "editor" | "viewer"
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sharing/members/${encodeURIComponent(memberUserId)}`,
    {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role }),
    }
  );
  if (!res.ok) throw new Error("Failed to update role");
}

export async function removeProjectMember(
  projectId: string,
  memberUserId: string
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sharing/members/${encodeURIComponent(memberUserId)}`,
    { method: "DELETE", credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to remove access");
}

export async function updateProjectGeneralAccess(
  projectId: string,
  payload: {
    generalAccess: GeneralAccess;
    generalRole: "editor" | "viewer";
    name?: string;
  }
): Promise<{
  generalAccess: GeneralAccess;
  generalRole: "editor" | "viewer";
  name: string;
}> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sharing/general`,
    {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error("Failed to update access");
  return (await res.json()) as {
    generalAccess: GeneralAccess;
    generalRole: "editor" | "viewer";
    name: string;
  };
}

export interface ProjectChangeItem {
  id: string;
  projectId: string;
  userId: string;
  userName: string;
  pageId: number | null;
  pageName: string | null;
  targetLabel: string;
  fieldLabel: string;
  oldValue: string;
  newValue: string;
  hasSnapshot?: number | boolean;
  createdAt: string;
}

export async function getProjectChanges(
  projectId: string,
  pageId?: number | null
): Promise<ProjectChangeItem[]> {
  const qs =
    typeof pageId === "number" ? `?pageId=${encodeURIComponent(String(pageId))}` : "";
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/changes${qs}`,
    { credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to load change history");
  const json = (await res.json()) as { changes: ProjectChangeItem[] };
  return json.changes || [];
}

export async function restoreProjectSnapshot(
  projectId: string,
  changeId: string
): Promise<{
  id: string;
  name: string;
  version: number;
  data: ProjectData;
}> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/changes/${encodeURIComponent(changeId)}/restore`,
    { method: "POST", credentials: "include" }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Failed to restore version");
  }
  return (await res.json()) as {
    id: string;
    name: string;
    version: number;
    data: ProjectData;
  };
}

export interface TaskCommentItem {
  id: string;
  projectId: string;
  rowId: string;
  userId: string;
  userName: string;
  body: string;
  mentions: string;
  createdAt: string;
}

export async function getProjectComments(
  projectId: string,
  rowId?: string
): Promise<TaskCommentItem[]> {
  const qs = rowId ? `?rowId=${encodeURIComponent(rowId)}` : "";
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/comments${qs}`,
    { credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to load comments");
  const json = (await res.json()) as { comments: TaskCommentItem[] };
  return json.comments || [];
}

export async function addTaskComment(
  projectId: string,
  rowId: string,
  body: string,
  mentions: string[] = []
): Promise<TaskCommentItem> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/comments`,
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rowId, body, mentions }),
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Failed to post comment");
  }
  const json = (await res.json()) as { comment: TaskCommentItem };
  return json.comment;
}

export async function deleteTaskComment(
  projectId: string,
  commentId: string
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/comments/${encodeURIComponent(commentId)}`,
    { method: "DELETE", credentials: "include" }
  );
  if (!res.ok) throw new Error("Failed to delete comment");
}
