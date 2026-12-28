import SwiftUI
import WebKit
import UIKit

struct ContentView: View {
    @State private var serverURL: String = UserDefaults.standard.string(forKey: "dropbeam_server_url") ?? ""
    @State private var showServerPrompt = false
    @State private var draftURL = ""
    @State private var shareFileURL: URL?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(serverURL.isEmpty ? "Offline / Direct P2P" : serverURL.replacingOccurrences(of: "http://", with: ""))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer()
                Button("Server") {
                    draftURL = serverURL
                    showServerPrompt = true
                }
                .font(.system(size: 12, weight: .semibold))
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Color(red: 17/255, green: 94/255, blue: 89/255))
                .foregroundColor(.white)
                .cornerRadius(7)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color(red: 15/255, green: 118/255, blue: 110/255))

            DropBeamWebView(serverURL: serverURL) { fileURL in
                shareFileURL = fileURL
            }
            .edgesIgnoringSafeArea(.bottom)
        }
        .alert("DropBeam Server", isPresented: $showServerPrompt) {
            TextField("http://192.168.43.1:3456", text: $draftURL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
            Button("Connect") {
                var trimmed = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty && !trimmed.hasPrefix("http://") && !trimmed.hasPrefix("https://") {
                    trimmed = "http://" + trimmed
                }
                serverURL = trimmed
                UserDefaults.standard.set(trimmed, forKey: "dropbeam_server_url")
            }
            Button("Offline Bundle") {
                serverURL = ""
                UserDefaults.standard.removeObject(forKey: "dropbeam_server_url")
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Enter your Android, Windows, macOS, or Linux DropBeam URL on the same Wi-Fi/Hotspot.")
        }
        .sheet(item: $shareFileURL) { url in
            ShareSheet(items: [url])
        }
    }
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

struct DropBeamWebView: UIViewRepresentable {
    let serverURL: String
    let onFileSaved: (URL) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onFileSaved: onFileSaved)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        config.userContentController.add(context.coordinator, name: "dropbeamSave")

        // Bridge window.DropBeamBridge.saveBase64File to iOS Files/Share Sheet
        let bridgeScript = """
        window.DropBeamBridge = {
          saveBase64File: function(filename, mimeType, base64Data) {
            window.webkit.messageHandlers.dropbeamSave.postMessage({
              filename: filename,
              mimeType: mimeType,
              base64: base64Data
            });
          }
        };
        """
        config.userContentController.addUserScript(
            WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        )

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        load(webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.lastLoaded != serverURL {
            load(webView)
            context.coordinator.lastLoaded = serverURL
        }
    }

    private func load(_ webView: WKWebView) {
        if !serverURL.isEmpty, let remote = URL(string: serverURL) {
            webView.load(URLRequest(url: remote))
        } else if let local = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            webView.loadFileURL(local, allowingReadAccessTo: local.deletingLastPathComponent())
        }
    }

    class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var lastLoaded: String = "__init__"
        let onFileSaved: (URL) -> Void

        init(onFileSaved: @escaping (URL) -> Void) {
            self.onFileSaved = onFileSaved
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "dropbeamSave",
                  let dict = message.body as? [String: Any],
                  let filename = dict["filename"] as? String,
                  let b64 = dict["base64"] as? String,
                  let data = Data(base64Encoded: b64) else {
                return
            }

            let safeName = filename.replacingOccurrences(of: "/", with: "_")
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            let dest = docs.appendingPathComponent(safeName)
            do {
                try data.write(to: dest, options: .atomic)
                DispatchQueue.main.async {
                    self.onFileSaved(dest)
                }
            } catch {}
        }
    }
}
