import Foundation
import Vision

guard CommandLine.arguments.count == 2 else { exit(2) }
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
exit(hasWorkspace ? 0 : 1)
