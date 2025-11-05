import { generateToken } from "../lib/utils.js";
import User from "../models/User.js";
import bcrypt from "bcrypt";
import cloudinary from "../lib/cloudinary.js"

// Signup a new user
export const signup = async (req,res)=> {
    const { fullName, email, password, bio } = req.body;

    try {
        if(!fullName || !email || !password || !bio) {
            return res.json({success: false, message: "Missing Details"})

        }
        const user = await User.findOne({email});
        if(user) {
            return res.json({success: false, message: "Account already exist"})
        }
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);
        const newUser = await User.create({
            fullName,email,password: hashedPassword,bio
        });

        const token = generateToken(newUser._id)
        res.json({success: true, userData: newUser, token, message: "Account created successfully"})
    } catch(error) {
        console.log(error.message);
        res.json({success: false, message: error.message})
    }
}


// controller to login a user

export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // ✅ 1. Find user by email
    const userData = await User.findOne({ email });

    // ✅ 2. Handle user not found
    if (!userData) {
      return res.json({ success: false, message: "User not found. Please sign up first." });
    }

    // ✅ 3. Compare password
    const isPasswordCorrect = await bcrypt.compare(password, userData.password);
    if (!isPasswordCorrect) {
      return res.json({ success: false, message: "Invalid email or password" });
    }

    // ✅ 4. Generate JWT token
    const token = generateToken(userData._id);

    // ✅ 5. Send response
    res.json({
      success: true,
      userData,
      token,
      message: "Login successful",
    });

  } catch (error) {
    console.error("Login error:", error.message);
    res.json({ success: false, message: error.message });
  }
};

// controller to check if user is authenticated

export const checkAuth = (req, res)=> {
    res.json ({ success: true, user: req.user});
}

// controller to update user profile details

export const updateProfile = async (req, res)=> {
    try {
        const { profilePic, bio, fullName } = req.body;
        const userId = req.user._id;
        let updatedUser;

        if(!profilePic) {
            updatedUser = await User.findByIdAndUpdate(userId, {bio, fullName},{new: true});
        }
        else{
            const upload  = await cloudinary.uploader.upload(profilePic);
            updatedUser = await User.findByIdAndUpdate(userId, {profilePic: upload.secure_url, bio, fullName}, {new: true});
        }
        res.json({ success: true, user: updatedUser });

    } catch(error) {
        console.log(error.message);
        res.json({success: false, message: error.message})
    }
}