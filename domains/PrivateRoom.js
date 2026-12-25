import Room from './Room.js';

class PrivateRoom extends Room {
	constructor(owner) {
		super(owner);

		this.last_view_peer_id = null;
		this.last_view_meta = null;
	}

	addView(connection) {
		if (!super.addView(connection)) {
			return false;
		}

		// send some standard info
		connection.send(['setId', 0, this.owner.id]);
		connection.send(['setLogin', 0, this.owner.login]);
		connection.send(['setDisplayName', 0, this.owner.display_name]);
		connection.send(['setCountryCode', 0, this.owner.country_code]);
		connection.send(['setProfileImageURL', 0, this.owner.profile_image_url]);
		connection.send(['setVdoNinjaURL', 0, this.owner.vdo_ninja_url]);

		// last video-enabled view always wins the video feed
		if (connection.meta._video) {
			this.last_view_peer_id = connection.id;
			this.last_view_meta = connection.meta;
			this.owner.makePlayer();
		}

		this.owner.onPrivateRoomViewAdded?.();
		return true;
	}

	removeView(connection) {
		const removed = super.removeView(connection);

		if (connection.id === this.last_view_peer_id) {
			this.last_view_peer_id = null;
			this.last_view_meta = null;
			this.owner.makePlayer();
		}

		if (removed && !this.hasViews()) {
			this.owner.onPrivateRoomEmpty?.();
		}

		return removed;
	}
}

export default PrivateRoom;
