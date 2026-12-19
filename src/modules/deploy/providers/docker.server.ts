import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolveSafeWorkspacePath } from "../../security/path-guard.ts";
import { redactSecrets } from "../../security/redact.ts";
import type { ProviderDeployResult } from "./vercel.server.ts";

export interface DockerValidationResult {
  valid: boolean;
  warnings: string[];
  errors: string[];
}

export interface DockerDeployOptions {
  workspaceRoot: string;
  imageName: string;
  tag?: string;
  push?: boolean;
  dryRun?: boolean;
  execCommand?: (
    bin: string,
    args: string[],
    cwd: string,
  ) => Promise<{ ok: boolean; exitCode: number | null; stdout: string; stderr: string }>;
}

export interface DockerDeployResult extends ProviderDeployResult {
  dockerfilePath: string;
  dockerignorePath: string;
  generatedDockerfile: boolean;
  validation: DockerValidationResult;
}

const IMAGE_TAG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;

export const HARDENED_DOCKERFILE_TEMPLATE = `# syntax=docker/dockerfile:1
FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
COPY --from=builder --chown=appuser:appgroup /app/.output ./.output
COPY --from=builder --chown=appuser:appgroup /app/package*.json ./
USER appuser
EXPOSE 8080
CMD ["node", ".output/server/index.mjs"]
`;

export const HARDENED_DOCKERIGNORE_TEMPLATE = `node_modules
.git
.env
.env.*
.nexus-data
dist-electron
dist-electron-main
screenshots
*.log
`;

export function validateDockerfile(content: string): DockerValidationResult {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!/^\s*FROM\s+/im.test(content)) {
    errors.push("Dockerfile must define at least one FROM instruction.");
  }
  if (/ADD\s+https?:\/\//i.test(content)) {
    errors.push("Remote URL ADD instructions are insecure; use pinned package managers or COPY.");
  }
  if (/\/var\/run\/docker\.sock/i.test(content)) {
    errors.push("Mounting or referencing docker.sock is prohibited.");
  }
  if (!/^\s*USER\s+(?!root\b)[a-zA-Z0-9_-]+/im.test(content)) {
    warnings.push("Consider specifying a non-root USER instruction in the final runtime stage.");
  }
  if (!/^\s*FROM\s+.+\s+AS\s+/im.test(content)) {
    warnings.push("Multi-stage build (FROM ... AS ...) is recommended to minimize final image size.");
  }

  return {
    valid: errors.length === 0,
    warnings,
    errors,
  };
}

export function ensureHardenedDockerArtifacts(workspaceRoot: string): {
  dockerfilePath: string;
  dockerignorePath: string;
  generatedDockerfile: boolean;
  validation: DockerValidationResult;
} {
  const dockerfileSafe = resolveSafeWorkspacePath(workspaceRoot, "Dockerfile");
  const dockerignoreSafe = resolveSafeWorkspacePath(workspaceRoot, ".dockerignore");
  let generatedDockerfile = false;

  if (!existsSync(dockerfileSafe.absolutePath)) {
    writeFileSync(dockerfileSafe.absolutePath, HARDENED_DOCKERFILE_TEMPLATE, "utf8");
    generatedDockerfile = true;
  }
  if (!existsSync(dockerignoreSafe.absolutePath)) {
    writeFileSync(dockerignoreSafe.absolutePath, HARDENED_DOCKERIGNORE_TEMPLATE, "utf8");
  }

  const content = readFileSync(dockerfileSafe.absolutePath, "utf8");
  const validation = validateDockerfile(content);
  return {
    dockerfilePath: dockerfileSafe.relativePath,
    dockerignorePath: dockerignoreSafe.relativePath,
    generatedDockerfile,
    validation,
  };
}

async function spawnDocker(
  bin: string,
  args: string[],
  cwd: string,
): Promise<{ ok: boolean; exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      resolvePromise({ ok: false, exitCode: 1, stdout, stderr: err.message });
    });
    child.on("close", (exitCode) => {
      resolvePromise({
        ok: exitCode === 0,
        exitCode,
        stdout: redactSecrets(stdout),
        stderr: redactSecrets(stderr),
      });
    });
  });
}

export async function deployToDocker(options: DockerDeployOptions): Promise<DockerDeployResult> {
  const logs: string[] = [];
  const cleanImage = options.imageName.trim();
  const cleanTag = (options.tag ?? "latest").trim();

  if (!IMAGE_TAG_RE.test(cleanImage) || !/^[a-zA-Z0-9._-]+$/.test(cleanTag)) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      dockerfilePath: "Dockerfile",
      dockerignorePath: ".dockerignore",
      generatedDockerfile: false,
      validation: { valid: false, warnings: [], errors: ["Invalid Docker image name or tag."] },
      logs: ["Docker build aborted: invalid image or tag format."],
      error: "Invalid Docker image name or tag.",
    };
  }

  const artifacts = ensureHardenedDockerArtifacts(options.workspaceRoot);
  if (artifacts.generatedDockerfile) {
    logs.push("[docker] Generated hardened multi-stage Dockerfile and .dockerignore.");
  }
  if (!artifacts.validation.valid) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      ...artifacts,
      logs: [...logs, ...artifacts.validation.errors],
      error: artifacts.validation.errors.join(" "),
    };
  }

  const fullRef = `${cleanImage}:${cleanTag}`;
  if (options.dryRun) {
    logs.push(`[docker] Dry-run validated ${fullRef} (${artifacts.dockerfilePath}).`);
    return {
      ok: true,
      externalId: fullRef,
      deploymentUrl: null,
      ...artifacts,
      logs,
    };
  }

  const runner = options.execCommand ?? spawnDocker;
  logs.push(`[docker] Executing: docker build -t ${fullRef} .`);
  const buildRes = await runner("docker", ["build", "-t", fullRef, "."], options.workspaceRoot);
  for (const line of `${buildRes.stdout}\n${buildRes.stderr}`.split(/\r?\n/).filter(Boolean)) {
    logs.push(redactSecrets(line));
  }

  if (!buildRes.ok) {
    return {
      ok: false,
      externalId: fullRef,
      deploymentUrl: null,
      ...artifacts,
      logs,
      error: `docker build exited with code ${String(buildRes.exitCode)}.`,
    };
  }

  if (options.push) {
    logs.push(`[docker] Executing: docker push ${fullRef}`);
    const pushRes = await runner("docker", ["push", fullRef], options.workspaceRoot);
    for (const line of `${pushRes.stdout}\n${pushRes.stderr}`.split(/\r?\n/).filter(Boolean)) {
      logs.push(redactSecrets(line));
    }
    if (!pushRes.ok) {
      return {
        ok: false,
        externalId: fullRef,
        deploymentUrl: null,
        ...artifacts,
        logs,
        error: `docker push exited with code ${String(pushRes.exitCode)}.`,
      };
    }
  }

  return {
    ok: true,
    externalId: fullRef,
    deploymentUrl: null,
    ...artifacts,
    logs,
  };
}
