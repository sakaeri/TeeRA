// /api/upload をモックするテスト用。アップロード済み（まだ書類として保存していない）の
// ファイルの記録をDBに直接入れ、画面が受け取るURLを返す。中身は無いので開くことはできない。
export function insertUploadedFile(psql, { companyId, uploaderEmail, ext }) {
  const id = `testfile${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  psql(
    `insert into "PrivateFile" (id, "companyId", "uploadedByUserId", "blobUrl", "encryptionKey", "contentType") select '${id}', '${companyId}', u.id, 'https://example.com/${id}', 'x', 'image/jpeg' from "User" u where u.email='${uploaderEmail}';`,
  );
  return `/api/files/${id}.${ext}`;
}
