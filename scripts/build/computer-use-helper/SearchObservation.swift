enum SearchReadiness: String {
  case waiting
  case popup
  case expandedControl = "expanded_control"
  case inlineCandidate = "inline_candidate"
  case focusChanged = "focus_changed"
  case deadline
}

func searchReadiness(
  focusChanged: () -> Bool,
  hasPopup: () -> Bool,
  hasExpandedOptions: () -> Bool,
  labelsBeforeInput: Set<String>?,
  currentLabels: () -> Set<String>?,
  deadlineReached: () -> Bool
) -> SearchReadiness {
  if focusChanged() { return .focusChanged }
  if hasPopup() { return .popup }
  if hasExpandedOptions() { return .expandedControl }
  if let baseline = labelsBeforeInput, let current = currentLabels(), !current.isSubset(of: baseline) {
    return .inlineCandidate
  }
  return deadlineReached() ? .deadline : .waiting
}

func shouldRefreshSearchPopupInventory<T: Hashable>(
  observed: Set<T>, visible: Set<T>, shareable: Set<T>, retries: Int
) -> Bool {
  retries < 2 && !observed.intersection(visible).isSubset(of: shareable)
}
