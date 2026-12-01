import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { restoreMaxChats } from "../server/max-reconnect.mjs";
import { createReadReceipts } from "../server/receipts.mjs";

test("reconnecting the same MAX profile merges duplicate peers and keeps history isolated", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE direct_accounts(id TEXT PRIMARY KEY, channel TEXT, owner TEXT, external TEXT, status TEXT);
    CREATE TABLE chats(id TEXT PRIMARY KEY, channel TEXT, peer TEXT, owner TEXT, meta TEXT, UNIQUE(channel,peer));
    CREATE TABLE messages(id TEXT PRIMARY KEY, chat TEXT REFERENCES chats(id), remote TEXT, body TEXT);
    CREATE TABLE message_views(message TEXT REFERENCES messages(id), login TEXT, edited_text TEXT, reaction TEXT, hidden INTEGER, PRIMARY KEY(message,login));
    CREATE TABLE crm_chat_links(owner TEXT,chat TEXT REFERENCES chats(id),lead TEXT,contact TEXT,PRIMARY KEY(owner,chat,lead,contact));
    CREATE TABLE avatars(chat TEXT PRIMARY KEY REFERENCES chats(id),digest TEXT,jpeg TEXT);
    CREATE TABLE files(id TEXT PRIMARY KEY,chat TEXT);
    INSERT INTO direct_accounts VALUES('old','MAX','manager','7','removed'),('new','MAX','manager','7','online'),
      ('different-profile','MAX','manager','8','removed'),('different-owner','MAX','other','7','removed');
  `);
  createReadReceipts(db, () => {}, () => {});
  const insertChat = db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)");
  for (const [id, account, owner] of [
    ["original","old","manager"],["duplicate","new","manager"],["different-profile","different-profile","manager"],["different-owner","different-owner","other"],
  ]) insertChat.run(id, "MAX", account + ":100", owner, JSON.stringify({
    name: account === "new" ? "Собеседник" : "100", accountId: account, remotePeer: "100",
    ...(account === "new" ? { pinMessage: "second-message", phone: "+79990000001" } : {}),
  }));
  const insertMessage = db.prepare("INSERT INTO messages VALUES(?,?,?,?)");
  insertMessage.run("first-message","original","500",JSON.stringify({id:"first-message",text:"Исходное сообщение",status:"sent",file:{id:"file-1",name:"Заявка.pdf"}}));
  insertMessage.run("second-message","duplicate","500",JSON.stringify({id:"second-message",status:"read",files:[{id:"file-2",name:"Заявка.pdf"},{id:"file-3",name:"Смета.xlsx"}]}));
  insertMessage.run("new-message","duplicate","501",JSON.stringify({id:"new-message",text:"Уникальное сообщение"}));
  db.exec(`INSERT INTO files VALUES('file-2','duplicate');
    INSERT INTO message_views VALUES('second-message','manager','Отредактировано',NULL,0);
    INSERT INTO crm_chat_links VALUES('manager','duplicate','123','234');
    INSERT INTO read_positions VALUES('MAX','old:100','time',100),('MAX','new:100','time',90);`);
  const account = { id:"new", channel:"MAX", owner:"manager", external:"7" };
  assert.deepEqual(restoreMaxChats(db, account), ["original"]);
  assert.deepEqual(restoreMaxChats(db, account), []);
  const original = db.prepare("SELECT peer, meta FROM chats WHERE id='original'").get();
  assert.equal(original.peer, "new:100");
  const metadata = JSON.parse(original.meta);
  assert.equal(metadata.name, "Собеседник");
  assert.equal(metadata.pinMessage, "first-message");
  assert.equal(db.prepare("SELECT count(*) AS n FROM chats").get().n, 3);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages WHERE chat='original'").get().n, 2);
  const message = JSON.parse(db.prepare("SELECT body FROM messages WHERE id='first-message'").get().body);
  assert.equal(message.status, "read");
  assert.deepEqual(message.files.map(file => file.name), ["Заявка.pdf","Смета.xlsx"]);
  assert.equal(db.prepare("SELECT edited_text FROM message_views WHERE message='first-message'").get().edited_text, "Отредактировано");
  assert.equal(db.prepare("SELECT chat FROM files WHERE id='file-2'").get().chat, "original");
  assert.equal(db.prepare("SELECT position FROM read_positions WHERE peer='new:100'").get().position, 100);
  db.close();
});
