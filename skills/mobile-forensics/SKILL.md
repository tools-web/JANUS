---
name: mobile-forensics
label: 手机取证速查（iOS / Android）
description: iOS 全量提取与 iTunes 备份、Android 镜像/提取包实战取证速查：设备信息与 IMEI Luhn、Photos.sqlite 导入来源与连续性、Safari、WhatsApp、WeChat、Wi-Fi、Send Anywhere Realm 及只读 SQLite 核验。
---

# 手机取证实战速查（iOS / Android）

优先使用内置只读工具 `MobileForensics`（基于原生 `node:sqlite`，遇 `-wal/-shm` 自动拷贝至临时目录只读查询，绝不修改原始检材）。

## 1. iOS 高频核心检材落点与 `MobileForensics` 速查

| 目标问题 | 常见路径 | `MobileForensics` 动作 / 关键字段 |
| --- | --- | --- |
| 系统版本、型号、ICCID、IMEI | `iDevice_info.txt` | `action="device"`：`BuildVersion`、`IntegratedCircuitCardIdentity`；14 位 `MobileEquipmentIdentifier` 自动按 Luhn 算出 15 位 `IMEI15` |
| iCloud / 邮件 / 社交账号 | `Accounts3.sqlite` | `action="accounts"`：`ZACCOUNT.ZUSERNAME`、`ZACCOUNTDESCRIPTION` |
| 已知 Wi-Fi SSID | `var/preferences/com.apple.wifi.known-networks.plist` | `action="wifi"`：提取全部已知 SSID |
| 已安装应用 / 浏览器 / IM | `var/mobile/Applications/` 或 `AppDomain` | 查 Bundle ID：`net.whatsapp.WhatsApp`、`com.tencent.xin`、`com.apple.mobilesafari`、`com.estmob.paprika`（Send Anywhere） |
| 照片 GPS / 拍摄软件 / 下载来源 / 另存原名 | `Photos.sqlite` | `action="photos"`：`ZLATITUDE/ZLONGITUDE`、`ZORIGINALFILENAME`、`ZIMPORTEDBYBUNDLEIDENTIFIER`（Safari=`com.apple.mobilesafari`、AirDrop=`com.apple.sharingd`、相册编辑=`com.apple.mobileslideshow`、第三方修图=`com.Yooshr.Infltr` 等） |
| 相册编号跳号 / 中间是否存在删除文件 | `Photos.sqlite` | `action="order"` 传 `name` 与 `name_b`：核对 `Z_PK` 是否连续及中间资产数 |
| Safari 浏览与搜索词 | `var/mobile/Library/Safari/History.db` | `action="safari"`：自动解码 URL 中 `q=`/`wd=` 搜索词并转换 Apple 时间戳 |
| WhatsApp 群聊 / 封存群 | `ChatStorage.sqlite` | `action="wa_sessions"`（`archived_only=true` 查 `ZARCHIVED=1` 封存群） |
| WhatsApp 群成员与管理员 | `ChatStorage.sqlite` | `action="wa_members"`（`admins_only=true` 查 `ZISADMIN=1`，在群看 `ZISACTIVE=1`） |
| WhatsApp 共享坐标位置 | `ChatStorage.sqlite` | `action="wa_locations"`：`ZMESSAGETYPE=5` 关联 `ZWAMEDIAITEM` 经纬度 |
| WhatsApp 群头像哈希比对 | `group.net.whatsapp.WhatsApp.shared/Media/Profile/<jid>-<ts>.jpg` | 直接对原图计算 SHA-256 与题目选项比对 |
| WhatsApp / 系统通话记录 | `CallHistory.storedata` | `action="wa_calls"`：`ZSERVICE_PROVIDER`（含 `whatsapp`）、`ZORIGINATED`（1=呼出/0=呼入）、`ZDURATION` |
| 微信账号 / 视频号关注 | `Documents/<md5>/` | `action="wechat"`：核查 `MM.sqlite`、`WCDB_Contact.sqlite`、`finder/db/finder_main.db`（`finderFollowingListTable`）与 `wxid_` |
| 任意应用 SQLite / Realm | `*.sqlite` / `*.db` / `*.realm` | SQLite 用 `sqlite_tables` + `sqlite_query`（只读 `SELECT`）；Send Anywhere Realm 关注 `peerDeviceName`、`transferMode` 与文件名（Android 截图常为 `Screenshot_YYYYMMDD-...`，iOS 为 `IMG_xxxx`） |

## 2. Android 镜像与提取包速查

- **eMMC 原始镜像**（如 `blk0_sda.bin`）：先用 `Disk(action="layout")` 或 LovelyCarve 解析分区表，重点定位 `USERDATA`（`/data/data/<package>/databases`）与 `SYSTEM` 分区。
- **常见应用包名**：
  - WhatsApp：`com.whatsapp`（`msgstore.db`、`wa.db`）
  - 微信：`com.tencent.mm`（`EnMicroMsg.db`，若 SQLCipher 加密先查 `MicroMsg/` 下的 `uin` 与设备 `IMEI` 计算前 7 位 MD5 密钥）
  - Telegram：`org.telegram.messenger`（`cache4.db`）
  - Instagram：`com.instagram.android`

## 3. 时间戳换算速查

- **Apple CoreData / Cocoa**：`Unix 秒 = 值 + 978307200`（`MobileForensics` 已自动输出 UTC+8 与 UTC 双时区）。
- **WhatsApp / Android 毫秒时间戳**：13 位毫秒除以 1000；16 位微秒除以 1,000,000。
- **EXIF 方向**：`Orientation=1` 正常、`3` 旋转 180°、`6` 顺时针 90°、`8` 逆时针 90°。
