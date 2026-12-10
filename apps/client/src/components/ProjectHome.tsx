import {
  Archive,
  Bot,
  FolderInput,
  FolderOpen,
  Moon,
  Plus,
  Sun,
  Trash2,
  X
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  createProject,
  deleteProject,
  getProjects,
  importExistingProject,
  importZipProject
} from "../api";
import type { ThemeMode } from "../theme";
import type { ProjectRecord } from "../types";
import { AgentSettingsDialog } from "./AgentSettingsDialog";

type ProjectAction = "blank" | "directory" | "zip";

export function ProjectHome({
  theme,
  onToggleTheme
}: {
  theme: ThemeMode;
  onToggleTheme(): void;
}) {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [action, setAction] = useState<ProjectAction>();
  const [name, setName] = useState("");
  const [directoryPath, setDirectoryPath] = useState("");
  const [archive, setArchive] = useState<File>();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingProjectId, setDeletingProjectId] = useState<string>();
  const [error, setError] = useState("");
  const [projectListError, setProjectListError] = useState("");
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false);
  const archiveInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refreshProjects()
      .catch((nextError) => {
        setProjectListError(
          nextError instanceof Error
            ? nextError.message
            : "项目列表加载失败"
        );
      })
      .finally(() => setLoading(false));
  }, []);

  async function refreshProjects() {
    setProjects(await getProjects());
  }

  function selectAction(nextAction: ProjectAction) {
    setAction(nextAction);
    setName("");
    setDirectoryPath("");
    setArchive(undefined);
    setError("");
    setProjectListError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!action) return;
    setSubmitting(true);
    setError("");
    try {
      let project: ProjectRecord;
      if (action === "blank") {
        project = (await createProject(name)).project;
      } else if (action === "directory") {
        project = (await importExistingProject(name, directoryPath)).project;
      } else {
        if (!archive) throw new Error("请选择 ZIP 压缩包");
        project = (await importZipProject(name, archive)).project;
      }
      window.location.assign(`/projects/${encodeURIComponent(project.id)}`);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "项目创建失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function removeProject(project: ProjectRecord) {
    const confirmed = window.confirm(
      `删除「${project.name}」及其中的全部代码？此操作无法撤销。`
    );
    if (!confirmed) return;
    setDeletingProjectId(project.id);
    setProjectListError("");
    try {
      await deleteProject(project.id);
      await refreshProjects();
    } catch (nextError) {
      setProjectListError(
        nextError instanceof Error ? nextError.message : "项目删除失败"
      );
    } finally {
      setDeletingProjectId(undefined);
    }
  }

  return (
    <main className="project-home">
      <header className="project-home-header">
        <div>
          <h1>SimpleRCP</h1>
          <span>项目列表</span>
        </div>
        <div className="project-home-actions">
          <button
            className="home-theme-toggle"
            type="button"
            onClick={() => setAgentSettingsOpen(true)}
            aria-label="打开智能体设置"
            title="智能体设置"
            data-testid="agent-settings-open"
          >
            <Bot size={17} />
          </button>
          <button
            className="home-theme-toggle"
            type="button"
            onClick={onToggleTheme}
            aria-label={`切换到${theme === "dark" ? "浅色" : "深色"}模式`}
            title={`切换到${theme === "dark" ? "浅色" : "深色"}模式`}
            data-testid="theme-toggle"
          >
            {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </header>

      <section className="project-toolbar" aria-label="项目操作">
        <button type="button" onClick={() => selectAction("blank")} data-testid="new-project">
          <Plus size={16} /> 新建项目
        </button>
        <button type="button" onClick={() => selectAction("directory")} data-testid="import-directory">
          <FolderInput size={16} /> 添加目录
        </button>
        <button type="button" onClick={() => selectAction("zip")} data-testid="import-zip">
          <Archive size={16} /> 导入 ZIP
        </button>
      </section>

      {action ? (
        <form className="project-create-form" onSubmit={submit} data-testid="project-form">
          <div className="project-form-heading">
            <h2>{actionTitle(action)}</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setAction(undefined)}
              aria-label="关闭项目表单"
              title="关闭"
            >
              <X size={16} />
            </button>
          </div>
          <label>
            <span>项目名称</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={100}
              autoFocus
              data-testid="project-name"
            />
          </label>
          {action === "directory" ? (
            <label>
              <span>服务器上的绝对路径</span>
              <input
                value={directoryPath}
                onChange={(event) => setDirectoryPath(event.target.value)}
                required
                placeholder="/srv/projects/example"
                data-testid="project-directory"
              />
            </label>
          ) : null}
          {action === "zip" ? (
            <label>
              <span>ZIP 压缩包</span>
              <input
                ref={archiveInputRef}
                type="file"
                accept=".zip,application/zip"
                required
                onChange={(event) => setArchive(event.target.files?.[0])}
                data-testid="project-archive"
              />
            </label>
          ) : null}
          <div className="project-form-actions">
            <button type="submit" disabled={submitting} data-testid="create-project-submit">
              {submitting ? "处理中" : "创建"}
            </button>
          </div>
          {error ? <p className="project-form-error">{error}</p> : null}
        </form>
      ) : null}

      <section className="project-list-section">
        <div className="project-list-heading">
          <h2>可打开的项目</h2>
          <span>{projects.length}</span>
        </div>
        {projectListError ? (
          <p className="project-list-error">{projectListError}</p>
        ) : null}
        {loading ? <p className="project-list-empty">正在加载项目</p> : null}
        {!loading && !projectListError && projects.length === 0 ? (
          <p className="project-list-empty">暂无项目</p>
        ) : null}
        <ul className="project-list" data-testid="project-list">
          {projects.map((project) => (
            <li key={project.id}>
              <div className="project-list-icon"><FolderOpen size={18} /></div>
              <div className="project-list-main">
                <strong>{project.name}</strong>
                <span title={project.workspacePath}>{project.workspacePath}</span>
              </div>
              <time dateTime={project.lastOpenedAt}>
                {formatDate(project.lastOpenedAt)}
              </time>
              <div className="project-list-actions">
                <button
                  className="project-open"
                  type="button"
                  onClick={() => window.location.assign(`/projects/${encodeURIComponent(project.id)}`)}
                  data-testid={`open-project-${project.id}`}
                >
                  打开
                </button>
                {project.source !== "demo" ? (
                  <button
                    className="project-delete"
                    type="button"
                    onClick={() => void removeProject(project)}
                    disabled={Boolean(deletingProjectId)}
                    aria-label={`删除 ${project.name}`}
                    title="删除项目"
                    data-testid={`delete-project-${project.id}`}
                  >
                    <Trash2 size={15} />
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </section>
      {agentSettingsOpen ? (
        <AgentSettingsDialog onClose={() => setAgentSettingsOpen(false)} />
      ) : null}
    </main>
  );
}

function actionTitle(action: ProjectAction) {
  if (action === "blank") return "新建空项目";
  if (action === "directory") return "添加已有目录";
  return "导入 ZIP 压缩包";
}

function formatDate(timestamp: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(timestamp));
}
