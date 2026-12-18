#[cfg(not(target_os = "linux"))]
use rfd::FileDialog;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

const MAX_INPUT: usize = 4 << 20;
const MAX_OUTPUT: usize = 64 << 20;
const MAX_PENDING: usize = 64;
const CLOSED: &str = "ホストとの接続が終了しました";
const BUSY: &str = "ホストで処理中の要求が多すぎます";
const START: &str = "操作を開始";
const MEDIA: &str = "画像・音声・動画・PDF";
const EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "mp3", "wav", "mp4", "webm", "pdf",
];
type Reply = Result<Value, String>;

struct Connection {
    outgoing: mpsc::SyncSender<Vec<u8>>,
    pending: HashMap<u64, oneshot::Sender<Reply>>,
}

struct Pipe {
    connection: Mutex<Option<Connection>>,
    child: Mutex<Child>,
    next: AtomicU64,
}

pub struct Host(Arc<Pipe>);

impl Host {
    pub fn spawn(node: &Path, script: &Path, profile: &Path) -> io::Result<Self> {
        let mut cmd = Command::new(node);
        cmd.arg("--").arg(script).arg(profile);
        Self::start(cmd)
    }

    fn start(mut cmd: Command) -> io::Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_REPL_EXTERNAL_MODULE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (outgoing, writes) = mpsc::sync_channel(MAX_PENDING * 2);
        let (dialogs, prompts) = mpsc::sync_channel(MAX_PENDING);
        let host = Self(Arc::new(Pipe {
            connection: Mutex::new(Some(Connection {
                outgoing,
                pending: HashMap::new(),
            })),
            child: Mutex::new(child),
            next: AtomicU64::new(1),
        }));

        // Keep pipe backpressure and modal dialogs off both the UI and the response reader.
        let pipe = host.0.clone();
        thread::Builder::new()
            .name("host-write".into())
            .spawn(move || {
                for line in writes {
                    if pipe.connection.lock().unwrap().is_none() {
                        break;
                    }
                    if stdin.write_all(&line).is_err() {
                        pipe.stop();
                        return;
                    }
                }
                let _ = stdin.write_all(b"{\"shutdown\":true}\n");
            })?;

        let pipe = host.0.clone();
        thread::Builder::new()
            .name("host-dialog".into())
            .spawn(move || {
                for prompt in prompts {
                    if pipe.connection.lock().unwrap().is_none() {
                        break;
                    }
                    if pipe.answer_dialog(prompt).is_err() {
                        pipe.stop();
                        return;
                    }
                }
            })?;

        let pipe = host.0.clone();
        thread::Builder::new()
            .name("host-read".into())
            .spawn(move || {
                let mut input = BufReader::new(stdout);
                let mut chunks = HashMap::new();
                while let Ok(message) = read_frame(&mut input, MAX_OUTPUT) {
                    if message.get("dialog").is_some() {
                        if dialogs.try_send(message).is_err() {
                            break;
                        }
                    } else if pipe.reply(message, &mut chunks).is_err() {
                        break;
                    }
                }
                pipe.stop();
            })?;
        Ok(host)
    }

    pub async fn invoke(&self, raw: Value, action: Option<String>, audio: Option<String>) -> Reply {
        self.0
            .request(raw, action, audio)?
            .await
            .map_err(|_| CLOSED)?
    }

    pub fn is_closed(&self) -> bool {
        self.0.connection.lock().unwrap().is_none()
    }

    pub fn shutdown(&self) {
        self.0.stop();
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Pipe {
    fn request(
        &self,
        raw: Value,
        action: Option<String>,
        audio: Option<String>,
    ) -> Result<oneshot::Receiver<Reply>, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut message = json!({ "id":id, "raw":null, "action":null, "audio":null });
        message["raw"] = raw;
        message["action"] = action.into();
        message["audio"] = audio.into();
        let line = encode(&message)?;
        let (tx, rx) = oneshot::channel();
        let mut lock = self.connection.lock().unwrap();
        let connection = lock.as_mut().ok_or(CLOSED)?;
        if connection.pending.len() >= MAX_PENDING {
            return Err(BUSY.into());
        }
        connection.outgoing.try_send(line).map_err(|_| BUSY)?;
        connection.pending.insert(id, tx);
        Ok(rx)
    }

    fn reply(&self, mut msg: Value, chunks: &mut HashMap<u64, String>) -> Result<(), ()> {
        let id = positive_id(&msg["id"])?;
        // A history snapshot can exceed the frame limit. Only the reader owns
        // these buffers, so large JSON parses never hold the connection lock.
        if let Some(part) = msg.get("chunk") {
            let chunk = part.as_str().filter(|s| !s.is_empty()).ok_or(())?;
            let last = msg["last"].as_bool().ok_or(())?;
            if msg.as_object().ok_or(())?.len() != 3
                || !self
                    .connection
                    .lock()
                    .unwrap()
                    .as_ref()
                    .ok_or(())?
                    .pending
                    .contains_key(&id)
            {
                return Err(());
            }
            let buffer = chunks.entry(id).or_default();
            buffer.try_reserve(chunk.len()).map_err(|_| ())?;
            buffer.push_str(chunk);
            if !last {
                return Ok(());
            }
            msg = serde_json::from_str(&chunks.remove(&id).ok_or(())?).map_err(|_| ())?;
            if positive_id(&msg["id"])? != id {
                return Err(());
            }
        } else if chunks.contains_key(&id) || msg.get("last").is_some() {
            return Err(());
        }
        let result = match (msg.get("result"), msg.get("error")) {
            (Some(_), None) => Ok(msg["result"].take()),
            (None, Some(Value::String(err))) => Err(err.clone()),
            _ => return Err(()),
        };
        let tx = self
            .connection
            .lock()
            .unwrap()
            .as_mut()
            .ok_or(())?
            .pending
            .remove(&id)
            .ok_or(())?;
        let _ = tx.send(result);
        Ok(())
    }

    fn answer_dialog(&self, msg: Value) -> Result<(), ()> {
        let id = positive_id(&msg["dialog"])?;
        let kind = msg["kind"].as_str().ok_or(())?;
        let title = msg["title"].as_str().ok_or(())?;
        let detail = msg["detail"].as_str().ok_or(())?;
        let (paths, confirmed) = show_dialog(kind, title, detail);
        let reply = json!({ "dialog":id, "paths":paths, "confirmed":confirmed });
        let line = encode(&reply)
            .or_else(|_| encode(&json!({"dialog":id,"paths":[],"confirmed":false})))
            .map_err(|_| ())?;
        self.connection
            .lock()
            .unwrap()
            .as_ref()
            .ok_or(())?
            .outgoing
            .try_send(line)
            .map_err(|_| ())
    }

    fn stop(&self) {
        let mut child = self.child.lock().unwrap();
        // Dropping the only sender wakes the writer to send shutdown and close stdin.
        let Some(connection) = self.connection.lock().unwrap().take() else {
            return;
        };
        drop(connection);
        // Supervisors allow five seconds for descendants, followed by the
        // desktop host's one-second process-group check and temporary cleanup.
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(10)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn positive_id(value: &Value) -> Result<u64, ()> {
    value
        .as_u64()
        .filter(|&id| id > 0 && id <= 9_007_199_254_740_991)
        .ok_or(())
}

fn encode(message: &Value) -> Result<Vec<u8>, String> {
    let mut line = serde_json::to_vec(message).map_err(|err| err.to_string())?;
    if line.len() > MAX_INPUT {
        return Err("ホストへの要求が4 MiBを超えています".into());
    }
    line.push(b'\n');
    Ok(line)
}

fn read_frame(reader: &mut impl BufRead, limit: usize) -> io::Result<Value> {
    let mut line = Vec::new();
    reader.take(limit as u64 + 1).read_until(b'\n', &mut line)?;
    if line.pop() != Some(b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "ホストの応答が不正です",
        ));
    }
    Ok(serde_json::from_slice(&line)?)
}

fn show_dialog(kind: &str, title: &str, detail: &str) -> (Vec<String>, bool) {
    if title.contains('\0')
        || detail.contains('\0')
        || (kind == "confirm" && (title.is_empty() || detail.is_empty()))
    {
        return (vec![], false);
    }
    // Catch Rust panics on the same thread as the actual macOS dialog. Keep
    // malformed requests out of AppKit, including in non-windowed tests.
    let run = || guarded_dialog(|| native_dialog(kind, title, detail));
    #[cfg(target_os = "macos")]
    let (paths, confirmed) = dispatch2::run_on_main(|_| run());
    #[cfg(not(target_os = "macos"))]
    let (paths, confirmed) = run();
    let paths = paths
        .into_iter()
        .map(|path| path.into_os_string().into_string())
        .collect::<Result<Vec<_>, _>>()
        .unwrap_or_default();
    (paths, confirmed)
}

type DialogResult = (Vec<std::path::PathBuf>, bool);

fn guarded_dialog(run: impl FnOnce() -> DialogResult + std::panic::UnwindSafe) -> DialogResult {
    std::panic::catch_unwind(run).unwrap_or_else(|_| {
        eprintln!("ダイアログの表示に失敗したため、要求を拒否しました");
        (vec![], false)
    })
}

#[cfg(target_os = "macos")]
fn confirm(title: &str, detail: &str) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSAlertStyle, NSEventModifierFlags};
    use objc2_foundation::NSString;

    let Some(main) = MainThreadMarker::new() else {
        return false;
    };
    // Keep the warning in this application. Return and Escape have separate
    // negative responses; the action button has no keyboard shortcut.
    let alert = NSAlert::new(main);
    alert.setAlertStyle(NSAlertStyle::Warning);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(detail));
    for (label, key) in [("キャンセル", "\r"), (START, ""), ("閉じる", "\u{1b}")] {
        let button = alert.addButtonWithTitle(&NSString::from_str(label));
        button.setKeyEquivalent(&NSString::from_str(key));
        button.setKeyEquivalentModifierMask(NSEventModifierFlags::empty());
    }
    alert.runModal() == NSAlertSecondButtonReturn
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn confirm(title: &str, detail: &str) -> bool {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
    // The default button and the backend's cancel button must both deny.
    let answer = MessageDialog::new()
        .set_level(MessageLevel::Warning)
        .set_title(title)
        .set_description(detail)
        .set_buttons(MessageButtons::YesNoCancelCustom(
            "キャンセル".into(),
            START.into(),
            "閉じる".into(),
        ))
        .show();
    answer == MessageDialogResult::Custom(START.into())
}

#[cfg(not(target_os = "linux"))]
fn native_dialog(kind: &str, title: &str, detail: &str) -> DialogResult {
    if kind == "confirm" {
        return (vec![], confirm(title, detail));
    }
    let picker = FileDialog::new().set_title(title);
    let paths = match kind {
        "folder" => picker.pick_folder().into_iter().collect(),
        "file" => picker.pick_file().into_iter().collect(),
        "media" => picker
            .add_filter(MEDIA, EXTENSIONS)
            .pick_files()
            .unwrap_or_default(),
        _ => vec![],
    };
    (paths, false)
}

#[cfg(target_os = "linux")]
fn native_dialog(kind: &str, title: &str, detail: &str) -> DialogResult {
    use gtk::{prelude::*, FileChooserAction, ResponseType};

    // Tauri already owns GTK's main loop. Only the dialog worker waits for a
    // response; the UI thread continues to process events without a nested loop.
    let (tx, rx) = mpsc::channel();
    let (kind, title, detail) = (kind.to_owned(), title.to_owned(), detail.to_owned());
    gtk::glib::idle_add_once(move || {
        let parent = gtk::Window::list_toplevels()
            .into_iter()
            .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
            .find(|window| window.is_active());
        if kind == "confirm" {
            let dialog = gtk::MessageDialog::new(
                parent.as_ref(),
                gtk::DialogFlags::MODAL,
                gtk::MessageType::Warning,
                gtk::ButtonsType::None,
                &title,
            );
            dialog.set_secondary_text(Some(&detail));
            dialog.add_button("キャンセル", ResponseType::Cancel);
            dialog.add_button(START, ResponseType::Accept);
            dialog.set_default_response(ResponseType::Cancel);
            dialog.connect_response(move |dialog, response| {
                let _ = tx.send((vec![], response == ResponseType::Accept));
                if response != ResponseType::DeleteEvent {
                    dialog.close();
                }
            });
            dialog.show_all();
            return;
        }
        let action = match kind.as_str() {
            "file" | "media" => FileChooserAction::Open,
            "folder" => FileChooserAction::SelectFolder,
            _ => return,
        };
        let picker = gtk::FileChooserDialog::with_buttons(
            Some(&title),
            parent.as_ref(),
            action,
            &[
                ("キャンセル", ResponseType::Cancel),
                ("選択", ResponseType::Accept),
            ],
        );
        picker.set_modal(true);
        picker.set_create_folders(kind == "folder");
        if kind == "media" {
            picker.set_select_multiple(true);
            let filter = gtk::FileFilter::new();
            filter.set_name(Some(MEDIA));
            for extension in EXTENSIONS {
                filter.add_pattern(&format!("*.{extension}"));
                filter.add_pattern(&format!("*.{}", extension.to_uppercase()));
            }
            picker.add_filter(filter);
        }
        picker.connect_response(move |dialog, response| {
            let paths = if response == ResponseType::Accept {
                dialog.filenames()
            } else {
                vec![]
            };
            let _ = tx.send((paths, false));
            if response != ResponseType::DeleteEvent {
                dialog.close();
            }
        });
        picker.show_all();
    });
    rx.recv().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(code: &str) -> Host {
        let mut cmd = Command::new("node");
        cmd.env("NODE_OPTIONS", "--invalid-option")
            .arg("-e")
            .arg(format!(
                "setTimeout(() => process.exit(3), 5000).unref();\n{code}"
            ));
        Host::start(cmd).unwrap()
    }

    #[test]
    fn native_dialog_failure_denies_the_request() {
        assert_eq!(
            guarded_dialog(|| panic!("test dialog failure")),
            (vec![], false)
        );
    }

    #[test]
    fn dispatches_out_of_order_while_a_dialog_is_pending() {
        let host = fixture(
            r#"
            const write = frame => console.log(JSON.stringify(frame));
            let first;
            process.exitCode = 2;
            require("node:readline").createInterface({ input:process.stdin }).on("line", line => {
                const frame = JSON.parse(line);
                if (frame.shutdown) process.exitCode = 0;
                else if (frame.dialog === 42 && frame.confirmed === false && !frame.paths.length)
                    write({ id:first, result:null });
                else if (frame.raw?.type === "pick") first = frame.id;
                else if (frame.raw === null && frame.action === "transcribe" && frame.audio === "YQ==") {
                    write({ dialog:42, kind:"confirm", title:"missing detail", detail:"" });
                    write({ id:frame.id, error:"rejected" });
                }
            });
        "#,
        );
        let first = host.0.request(json!({"type":"pick"}), None, None).unwrap();
        let second = host
            .0
            .request(Value::Null, Some("transcribe".into()), Some("YQ==".into()))
            .unwrap();
        assert_eq!(second.blocking_recv().unwrap(), Err("rejected".into()));
        assert_eq!(first.blocking_recv().unwrap(), Ok(Value::Null));
        host.shutdown();
        assert!(host.0.child.lock().unwrap().wait().unwrap().success());
        assert!(host.0.request(json!({}), None, None).is_err());
    }

    #[test]
    fn reassembles_over_64_mib_with_an_interleaved_reply() {
        let host = fixture(
            r#"
            const write = frame => console.log(JSON.stringify(frame));
            let first;
            require("node:readline").createInterface({ input:process.stdin }).on("line", line => {
                const {id, shutdown} = JSON.parse(line);
                if (shutdown) return;
                if (!first) {
                    first = id;
                    write({id, chunk:'{"id":'+id+',"result":"', last:false});
                    return;
                }
                write({id, result:"先に完了"});
                const chunk = "x".repeat(4 << 20);
                for (let i = 0; i < 16; i++) write({id:first, chunk, last:false});
                write({id:first, chunk:'終"}', last:true});
            });
        "#,
        );
        let first = host.0.request(json!({}), None, None).unwrap();
        let second = host.0.request(json!({}), None, None).unwrap();
        assert_eq!(second.blocking_recv().unwrap(), Ok(json!("先に完了")));
        let result = first.blocking_recv().unwrap().unwrap();
        let text = result.as_str().unwrap();
        assert!(text.ends_with("終"));
        assert_eq!(text.len(), MAX_OUTPUT + "終".len());
        assert!(!host.is_closed());
    }

    #[test]
    fn refuses_a_chunked_reply_for_another_id() {
        let host = fixture(
            r#"
            process.stdin.once("data", () => console.log(JSON.stringify({
                id:1, chunk:JSON.stringify({id:2, result:true}), last:true
            })));
            "#,
        );
        let reply = host.0.request(json!({}), None, None).unwrap();
        assert!(reply.blocking_recv().is_err());
        assert!(host.is_closed());
    }

    #[test]
    fn bounds_pending_work_and_releases_waiters_on_shutdown() {
        let host = fixture("process.stdin.resume()");
        let replies: Vec<_> = (0..MAX_PENDING)
            .map(|_| host.0.request(json!({}), None, None).unwrap())
            .collect();
        assert_eq!(host.0.request(json!({}), None, None).unwrap_err(), BUSY);
        host.shutdown();
        for reply in replies {
            assert!(reply.blocking_recv().is_err());
        }
    }

    #[test]
    fn invalid_response_reaps_the_sidecar() {
        let host = fixture(r#"process.stdin.once("data", () => console.log('{"id":1}'));"#);
        let reply = host.0.request(json!({}), None, None).unwrap();
        assert!(reply.blocking_recv().is_err());
        assert!(host.0.child.lock().unwrap().try_wait().unwrap().is_some());
    }

    #[test]
    fn bounds_each_frame_in_bytes_including_unterminated_input() {
        let mut data = &b"null\ntrue\nfalse\n"[..];
        assert_eq!(read_frame(&mut data, 4).unwrap(), Value::Null);
        assert_eq!(read_frame(&mut data, 4).unwrap(), Value::Bool(true));
        assert!(read_frame(&mut data, 4).is_err());
        assert_eq!(data, b"\n");
        assert!(read_frame(&mut &b"null"[..], 4).is_err());
        assert!(encode(&Value::String("a".repeat(MAX_INPUT))).is_err());
    }
}
