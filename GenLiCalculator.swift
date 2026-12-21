import AppKit
import WebKit

private let calculatorURL = URL(string: "https://anton-pevitsyn.github.io/genli-gpu-calculator/")!

final class CalculatorApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private let status = NSTextField(labelWithString: "")
    private let retryButton = NSButton(title: "Повторить загрузку", target: nil, action: nil)

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "printCalculation")
        config.userContentController.addUserScript(WKUserScript(
            source: "window.print = () => window.webkit.messageHandlers.printCalculation.postMessage(null);",
            injectionTime: .atDocumentStart, forMainFrameOnly: true
        ))
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        retryButton.target = self
        retryButton.action = #selector(reloadCalculator)
        let content = NSView()
        let message = NSStackView(views: [status, retryButton])
        message.orientation = .vertical
        message.spacing = 12
        for item in [webView!, message] {
            item.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(item)
        }
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: content.topAnchor),
            webView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            message.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            message.centerYAnchor.constraint(equalTo: content.centerYAnchor)
        ])
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1130, height: 810),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "ГенЛи — расчёт ГПУ"
        window.contentView = content
        window.minSize = NSSize(width: 520, height: 480)
        window.center()
        window.makeKeyAndOrderFront(nil)
        configureMenu()
        NSApp.activate(ignoringOtherApps: true)
        reloadCalculator()
    }

    private func configureMenu() {
        let menu = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Завершить «ГенЛи»", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        menu.addItem(appItem)
        let editItem = NSMenuItem(title: "Правка", action: nil, keyEquivalent: "")
        let editMenu = NSMenu(title: "Правка")
        for (title, action, key) in [("Отменить", "undo:", "z"), ("Вырезать", "cut:", "x"),
                                     ("Копировать", "copy:", "c"), ("Вставить", "paste:", "v"),
                                     ("Выделить всё", "selectAll:", "a")] {
            editMenu.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        editItem.submenu = editMenu
        menu.addItem(editItem)
        let calculatorItem = NSMenuItem(title: "Расчёт", action: nil, keyEquivalent: "")
        let calculatorMenu = NSMenu(title: "Расчёт")
        for (title, action, key) in [("Обновить", #selector(reloadCalculator), "r"),
                                     ("Открыть в браузере", #selector(openInBrowser), ""),
                                     ("Печать / сохранить PDF", #selector(printCalculation), "p")] {
            calculatorMenu.addItem(withTitle: title, action: action, keyEquivalent: key).target = self
        }
        calculatorItem.submenu = calculatorMenu
        menu.addItem(calculatorItem)
        NSApp.mainMenu = menu
    }

    @objc private func reloadCalculator() {
        status.stringValue = "Загружаем калькулятор…"
        status.isHidden = false
        retryButton.isHidden = true
        webView.isHidden = true
        webView.load(URLRequest(url: calculatorURL))
    }

    @objc private func openInBrowser() { NSWorkspace.shared.open(calculatorURL) }

    @objc private func printCalculation() {
        guard !webView.isHidden else { return }
        let printInfo = NSPrintInfo.shared.copy() as! NSPrintInfo
        printInfo.horizontalPagination = .fit
        webView.printOperation(with: printInfo).runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
              isCalculatorPage(url) else { return }
        printCalculation()
    }

    private func isCalculatorPage(_ url: URL) -> Bool {
        guard url.scheme == "https", url.host == calculatorURL.host else { return false }
        let base = calculatorURL.path.hasSuffix("/") ? String(calculatorURL.path.dropLast()) : calculatorURL.path
        return url.path == base || url.path.hasPrefix(base + "/")
    }

    private func openExternal(_ url: URL) {
        if ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload {
            decisionHandler(.download)
        } else if let url = action.request.url, isCalculatorPage(url) {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated, let url = action.request.url { openExternal(url) }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openExternal(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        status.isHidden = true
        retryButton.isHidden = true
        webView.isHidden = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showLoadError(error)
    }

    private func showLoadError(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        status.stringValue = "Калькулятор недоступен. Проверьте подключение к интернету."
        status.isHidden = false
        retryButton.isHidden = false
        webView.isHidden = true
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { answer in
            completionHandler(answer == .OK ? panel.url : nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = CalculatorApp()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
