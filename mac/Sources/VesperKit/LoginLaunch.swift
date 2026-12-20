import CoreServices
import Foundation

/// True when the open-application event says the system started the app as a login item.
/// The event is only current while the launch is being handled, so read it there.
public func launchedAsLoginItem(_ event: NSAppleEventDescriptor?) -> Bool {
    event?.eventID == AEEventID(kAEOpenApplication)
        && event?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
}
