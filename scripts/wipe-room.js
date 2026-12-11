const { createBlobStore } = require("../api/_lib/room-blob");
const { wipeRoom } = require("../api/_lib/room-core");

async function main() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.log("這個環境沒有儲存金鑰，沒有刪除任何資料。");
    return;
  }
  const removed = await wipeRoom(createBlobStore());
  console.log(`已刪除 ${removed} 個聊天室檔案。`);
}

main().catch(() => {
  console.log("清除聊天室資料沒有完成。");
  process.exitCode = 1;
});
