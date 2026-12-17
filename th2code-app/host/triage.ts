import { constants, type BigIntStats } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { extname } from "node:path";
import type { Decision, Member, Attachment, Target } from "../contract.ts";
import { score } from "../adapters/decision.ts";

const types = new Map(
	Object.entries({
		".png": "image/png",
		".jpg": "image/jpeg",
		".jpeg": "image/jpeg",
		".webp": "image/webp",
		".pdf": "application/pdf",
		".mp3": "audio/mpeg",
		".wav": "audio/wav",
		".mp4": "video/mp4",
		".webm": "video/webm",
	}),
);
export async function loadMedia(paths: string[]) {
	if (paths.length < 1 || paths.length > 4)
		throw Error("資料は1〜4件を指定してください");
	// The picker returns paths only. Replacements before each initial lstat
	// cannot be detected. Capture every identity before opening any file.
	const selections = await Promise.all(
		paths.map(async (path) => {
			const mimeType = types.get(extname(path).toLowerCase());
			if (!mimeType) throw Error("未対応のファイルです");
			const selected = await lstat(path, { bigint: true });
			if (!selected.isFile()) throw Error("未対応のファイルです");
			return { path, mimeType, selected };
		}),
	);
	let remaining = 8 * 1024 * 1024;
	for (const { selected } of selections) {
		if (!selected.size || selected.size > remaining)
			throw Error("添付は空でなく合計8 MiB以下にしてください");
		remaining -= Number(selected.size);
	}
	const result: Attachment[] = [];
	for (const { path, mimeType, selected } of selections) {
		const verify = (current: BigIntStats) => {
			if (
				!current.isFile() ||
				current.dev !== selected.dev ||
				current.ino !== selected.ino ||
				current.size !== selected.size ||
				current.mtimeNs !== selected.mtimeNs ||
				current.ctimeNs !== selected.ctimeNs
			)
				throw Error("読込中に資料が変化しました");
		};
		// Check both the handle and the path even where O_NOFOLLOW is unavailable.
		const file = await open(
			path,
			constants.O_RDONLY |
				(constants.O_NOFOLLOW ?? 0) |
				(constants.O_NONBLOCK ?? 0),
		);
		try {
			verify(await file.stat({ bigint: true }));
			verify(await lstat(path, { bigint: true }));
			const size = Number(selected.size);
			const bytes = Buffer.alloc(size + 1);
			const { bytesRead } = await file.read(bytes);
			if (bytesRead !== size) throw Error("読込中に資料が変化しました");
			verify(await file.stat({ bigint: true }));
			verify(await lstat(path, { bigint: true }));
			result.push({
				mimeType,
				data: bytes.subarray(0, bytesRead).toString("base64"),
			});
		} finally {
			await file.close();
		}
	}
	return result;
}
export async function triage(
	key: string,
	task: string,
	lead: Member,
	options: Decision,
	files: Attachment[],
	signal: AbortSignal,
	evaluate = score,
	supported: (target: Target) => readonly string[] = () => [],
) {
	if (!key.trim()) throw Error("Decision 2 には GEMINI_API_KEY が必要です");
	if (!options.light && !options.media && !options.documents.length)
		throw Error("判定内容を選択してください");
	if (options.media !== Boolean(files.length))
		throw Error("添付を確認してください");
	if (
		options.media &&
		[lead.target, options.light].some(
			(t) => t && t.connectionId !== "gemini-api",
		)
	)
		throw Error("添付には Gemini 第1接続を指定してください");
	let target = { ...lead.target };
	const accepted: string[] = [];
	const media: Attachment[] = [];
	async function judge(
		mode: "route" | "rag" | "media",
		data?: string,
		mime?: string,
	) {
		signal.throwIfAborted();
		const p = await evaluate(key, { mode, task, data, mime }, signal);
		signal.throwIfAborted();
		if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("判定値が不正です");
		return p;
	}
	const difficulty = options.light ? await judge("route") : undefined;
	let unsupported = "";
	if (options.light && difficulty !== undefined) {
		const heavy = difficulty >= 0.5;
		if (!heavy) target = { ...options.light };
		delete target.effort;
		const wanted = heavy ? "high" : "low";
		if (
			target.provider === "codex" ||
			target.provider === "claude-code" ||
			target.provider === "antigravity"
		) {
			// 公式応答が明示した effort だけを送る。別段階への黙示置換はしない。
			if (supported(target).includes(wanted)) target.effort = wanted;
			else unsupported = "（" + wanted + " 非対応）";
		}
	}
	for (const doc of options.documents)
		if ((await judge("rag", doc)) >= 0.7) accepted.push(doc);
	for (const f of files)
		if ((await judge("media", f.data, f.mimeType)) >= 0.7) media.push(f);
	return {
		target,
		media,
		accepted,
		summary: [
			difficulty === undefined ? "" : "難易度 " + difficulty.toFixed(2),
			target.connectionId +
				" / " +
				target.modelId +
				" / " +
				(target.effort ?? "公式既定" + unsupported),
			"資料 " + accepted.length + "/" + options.documents.length,
			"添付 " + media.length + "/" + files.length,
		]
			.filter(Boolean)
			.join(" ・ "),
	};
}
