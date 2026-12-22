import SwiftUI

/// "Polish this" and "Ask about this" in the share sheet.
struct ShareView: View {
  @ObservedObject var model: ShareModel
  @FocusState private var questionFocused: Bool

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          preview
          if let problem = model.setupProblem {
            Label(problem, systemImage: "exclamationmark.triangle")
              .foregroundStyle(.orange)
          } else {
            content
          }
        }
        .padding()
      }
      .navigationTitle("Undertone")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { model.close() }
        }
      }
    }
  }

  @ViewBuilder
  private var preview: some View {
    switch model.item {
    case let .picture(picture):
      Image(uiImage: picture.preview)
        .resizable()
        .scaledToFit()
        .frame(maxHeight: 220)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityLabel("The shared picture")
    case let .text(text):
      Text(text)
        .font(.callout)
        .lineLimit(8)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(UIColor.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
    default:
      EmptyView()
    }
  }

  @ViewBuilder
  private var content: some View {
    switch model.phase {
    case .loading:
      ProgressView()
    case .ready:
      if !model.isPicture {
        Picker("What to do", selection: $model.mode) {
          ForEach(ShareModel.Mode.allCases) { mode in
            Text(mode == .polish ? String(localized: "Polish this") : String(localized: "Ask about this")).tag(mode)
          }
        }
        .pickerStyle(.segmented)
      }
      if model.mode == .polish, !model.isPicture {
        polishChoices
      } else {
        askForm
      }
    case let .working(label):
      HStack(spacing: 10) {
        ProgressView()
        Text("\(label)…")
        Spacer()
        Button("Cancel") { model.cancel() }
      }
    case let .done(result):
      VStack(alignment: .leading, spacing: 12) {
        if model.copied {
          Label("Copied — paste it anywhere", systemImage: "checkmark.circle.fill")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.green)
        }
        Text(result)
          .textSelection(.enabled)
        HStack {
          Button {
            model.copy(result)
          } label: {
            Label("Copy", systemImage: "doc.on.doc")
          }
          .buttonStyle(.bordered)
          Button("Done") { model.close() }
            .buttonStyle(.borderedProminent)
        }
      }
    case let .failed(message):
      VStack(alignment: .leading, spacing: 12) {
        Label(message, systemImage: "exclamationmark.triangle")
          .foregroundStyle(.orange)
        if model.item != nil, model.setupProblem == nil {
          Button("Try again") { model.tryAgain() }
        }
      }
    }
  }

  private var polishChoices: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Rewrite with one of your prompts. The result is copied.")
        .font(.footnote)
        .foregroundStyle(.secondary)
      if model.prompts.isEmpty {
        Text("Add polish prompts in Undertone → Style.")
          .font(.footnote)
      }
      ForEach(model.prompts, id: \.id) { prompt in
        Button {
          model.polish(promptId: prompt.id)
        } label: {
          Label(prompt.name, systemImage: "sparkles")
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.bordered)
      }
    }
  }

  private var askForm: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Type your question, or use the keyboard's microphone to say it.")
        .font(.footnote)
        .foregroundStyle(.secondary)
      TextField("What does this say? What should I reply?", text: $model.question, axis: .vertical)
        .textFieldStyle(.roundedBorder)
        .focused($questionFocused)
        .submitLabel(.send)
        .onSubmit { model.ask() }
      Button {
        model.ask()
      } label: {
        Label("Ask", systemImage: "questionmark.bubble")
      }
      .buttonStyle(.borderedProminent)
      .disabled(model.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    .onAppear { questionFocused = true }
  }
}
