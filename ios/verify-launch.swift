import Foundation
import Vision

guard (2...3).contains(CommandLine.arguments.count) else { exit(2) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US", "ru-RU"]
let image = URL(fileURLWithPath: CommandLine.arguments[1])
do {
    try VNImageRequestHandler(url: image).perform([request])
} catch {
    exit(2)
}
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
let hasWorkspace = text.contains("bechat.invalid") && text.contains("рабочее пространство")
let label = CommandLine.arguments.count == 3 ? CommandLine.arguments[2] : "открыть bechat"
exit(hasWorkspace && text.contains(label) ? 0 : 1)
